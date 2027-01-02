package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/chromedp/cdproto/target"
	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/localipc"
)

const macHostID = "local-mac"

func macBrowserSocket() string {
	if runtime.GOOS != "darwin" || (identity.Getenv("MUXTERM_DEV_INSTANCE") == "1" && identity.Getenv("MUXTERM_BROWSER_CONTROL_SOCKET") == "") {
		return ""
	}
	path, err := localipc.BrowserSocket()
	if err != nil {
		return ""
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode()&os.ModeSocket == 0 {
		return ""
	}
	return path
}

func macBrowserAction(ctx context.Context, client *http.Client, chat, action string, id target.ID, result any) error {
	body, err := json.Marshal(map[string]string{"sessionId": chat, "action": action, "id": string(id)})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://unix/action", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return errors.New("Mac browser unavailable")
	}
	return json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(result)
}

func listMacTabs(ctx context.Context, path, chat string) ([]browserTab, error) {
	client := localipc.BrowserClient(path)
	defer client.CloseIdleConnections()
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var result struct{ Tabs []browserTab }
	if err := macBrowserAction(ctx, client, chat, "tabs", "", &result); err != nil {
		return nil, err
	}
	for i := range result.Tabs {
		t := &result.Tabs[i]
		if !strings.HasPrefix(string(t.ID), chat+":") {
			return nil, errTabUnavailable
		}
		t.HostID, t.SessionID = macHostID, chat
	}
	return result.Tabs, nil
}

func startMacCast(root context.Context, chat string, id target.ID) (*tabCast, error) {
	path := macBrowserSocket()
	if path == "" || !strings.HasPrefix(string(id), chat+":") {
		return nil, errTabUnavailable
	}
	tabs, err := listMacTabs(root, path, chat)
	if err != nil {
		return nil, err
	}
	for _, tab := range tabs {
		if tab.ID == id {
			ctx, stop := context.WithCancel(root)
			cast := &tabCast{stop: stop, done: make(chan struct{}), changed: make(chan struct{})}
			go cast.pullMacFrames(ctx, path, chat, id)
			return cast, nil
		}
	}
	return nil, errTabUnavailable
}

// Hold a native presentation for exactly as long as this shared cast. The
// screenshots still have their individual IPC timeouts.
func openMacPresentation(ctx context.Context, path, chat string, id target.ID) (*http.Response, error) {
	client := localipc.BrowserClient(path)
	client.Timeout = 0
	transport := client.Transport.(*http.Transport)
	transport.ResponseHeaderTimeout = 20 * time.Second
	transport.DisableKeepAlives = true
	query := url.Values{"sessionId": {chat}, "id": {string(id)}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://unix/capture?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	res, err := client.Do(req)
	if err == nil && res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, errTabUnavailable
	}
	return res, err
}

// The native command snapshots the existing WKWebView. Never select, open or
// resize it for a viewer. Wait between completed requests even on a slow host.
func (cast *tabCast) pullMacFrames(ctx context.Context, path, chat string, id target.ID) {
	defer close(cast.done)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	presentation, err := openMacPresentation(ctx, path, chat, id)
	if err != nil {
		return
	}
	go func() {
		// If the native app exits, end this cast even if its socket path is reused.
		_, _ = io.Copy(io.Discard, presentation.Body)
		presentation.Body.Close()
		cancel()
	}()
	client := localipc.BrowserClient(path)
	defer client.CloseIdleConnections()
	log.Printf("chat browser capture started: %s", id)
	defer log.Printf("chat browser capture stopped: %s", id)
	for ctx.Err() == nil {
		var shot struct {
			MimeType string
			Data     []byte
		}
		if err := macBrowserAction(ctx, client, chat, "screenshot", id, &shot); err != nil || shot.MimeType != "image/jpeg" || len(shot.Data) == 0 {
			return
		}
		cast.publish(shot.Data, nil)
		select {
		case <-ctx.Done():
			return
		case <-time.After(250 * time.Millisecond):
		}
	}
}
