package server

import (
	"bytes"
	"context"
	"crypto/rand"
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
	return macBrowserRequest(ctx, client, "/action", map[string]string{"sessionId": chat, "action": action, "id": string(id)}, result)
}

func macBrowserRequest(ctx context.Context, client *http.Client, endpoint string, command, result any) error {
	body, err := json.Marshal(command)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://unix"+endpoint, bytes.NewReader(body))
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

type macViewer struct {
	client *http.Client
	chat   string
	id     target.ID
	lease  string
}

func (cast *tabCast) syncMacState(state viewerState) {
	c := &cast.control
	c.mu.Lock()
	defer c.mu.Unlock()
	if state.Generation <= c.generation {
		return
	}
	c.owner, c.local, c.generation = state.Controller, state.Local, state.Generation
	close(c.changed)
	c.changed = make(chan struct{})
}

func (cast *tabCast) macCommand(ctx context.Context, viewer uint64, action string, input viewerInput) error {
	m := cast.mac
	cmd := struct {
		viewerInput
		SessionID string    `json:"sessionId"`
		ID        target.ID `json:"id"`
		Lease     string    `json:"lease"`
		Viewer    uint64    `json:"viewer"`
		Action    string    `json:"action"`
	}{input, m.chat, m.id, m.lease, viewer, action}
	var state viewerState
	if err := macBrowserRequest(ctx, m.client, "/viewer", cmd, &state); err != nil {
		return err
	}
	cast.syncMacState(state)
	return nil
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
			lease := ""
			if tab.CanClick {
				lease = rand.Text()
				cast.mac = &macViewer{localipc.BrowserClient(path), chat, id, lease}
				cast.control.changed = make(chan struct{})
			}
			presentation, err := openMacPresentation(ctx, path, chat, id, lease)
			if err != nil {
				stop()
				return nil, err
			}
			go cast.pullMacFrames(ctx, path, chat, id, presentation)
			return cast, nil
		}
	}
	return nil, errTabUnavailable
}

// Hold a native presentation for exactly as long as this shared cast. The
// screenshots still have their individual IPC timeouts.
func openMacPresentation(ctx context.Context, path, chat string, id target.ID, lease string) (*http.Response, error) {
	client := localipc.BrowserClient(path)
	client.Timeout = 0
	transport := client.Transport.(*http.Transport)
	transport.ResponseHeaderTimeout = 20 * time.Second
	transport.DisableKeepAlives = true
	query := url.Values{"sessionId": {chat}, "id": {string(id)}, "lease": {lease}}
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
// navigate it for a viewer. Wait between completed requests even on a slow host.
func (cast *tabCast) pullMacFrames(ctx context.Context, path, chat string, id target.ID, presentation *http.Response) {
	defer close(cast.done)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	if cast.mac != nil {
		defer cast.mac.client.CloseIdleConnections()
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
			frameViewport
			Control  viewerState
			MimeType string
			Data     []byte
		}
		if err := macBrowserAction(ctx, client, chat, "screenshot", id, &shot); err != nil || shot.MimeType != "image/jpeg" || len(shot.Data) == 0 {
			return
		}
		if cast.mac != nil {
			cast.syncMacState(shot.Control)
		}
		var geometry *frameGeometry
		if shot.Width > 0 && shot.Height > 0 {
			geometry = &frameGeometry{frameViewport: shot.frameViewport}
		}
		cast.publish(shot.Data, geometry)
		select {
		case <-ctx.Done():
			return
		case <-time.After(250 * time.Millisecond):
		}
	}
}
