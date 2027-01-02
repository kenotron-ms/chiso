package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/browserhost"
)

func (c *Companion) initBrowserStreams() {
	if runtime.GOOS != "darwin" {
		return
	}
	host, _ := os.Hostname()
	c.browserHostname = host
	c.browserStreams = browserhost.New(c.newBrowserSource, "", host, "native", runtime.GOOS)
}
func (c *Companion) newBrowserSource(ctx context.Context, scope, id, address string) (browserhost.Source, error) {
	c.mu.Lock()
	exists := c.browserTabs[id] != nil
	c.mu.Unlock()
	if exists {
		return &nativeBrowserSource{c: c, id: id, scope: scope}, nil
	}
	c.bridgeMu.Lock()
	defer c.bridgeMu.Unlock()
	if !exists {
		if e := c.browserOpen(id, address, false); e != nil {
			return nil, e
		}
		session := ""
		if strings.HasPrefix(scope, "chat-") {
			session = strings.TrimPrefix(scope, "chat-")
		}
		c.announceBrowserTab(id, address, true, session)
	}
	return &nativeBrowserSource{c: c, id: id, scope: scope}, nil
}
func (c *Companion) importBrowserStreams(scope string) {
	if c.browserStreams == nil {
		return
	}
	c.bridgeMu.Lock()
	_, tabs := c.browserState()
	c.bridgeMu.Unlock()
	for _, tab := range tabs {
		if browserhost.ScopeForNative(tab.ID) != scope {
			continue
		}
		ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
		r, e := c.browserStreams.Ensure(ctx, scope, tab.ID, tab.URL)
		stop()
		if e == nil {
			r.UpdatePage(browserhost.Page{ID: tab.ID, URL: tab.URL, Title: tab.Title, CanGoBack: tab.CanGoBack, CanGoForward: tab.CanGoForward})
		}
	}
}
func (c *Companion) handleBrowserStreams(w http.ResponseWriter, r *http.Request) {
	if c.browserStreams == nil {
		http.Error(w, "Native browser unavailable", 503)
		return
	}
	if !browserhost.SameOrigin(r) {
		http.Error(w, "Browser access unavailable", 403)
		return
	}
	rest := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/sdk-browser"), "/")
	if rest == "" {
		browserhost.WriteJSON(w, map[string]any{"available": true, "host": c.browserHostname, "hostOS": "darwin", "backend": "native"})
		return
	}
	parts := strings.Split(rest, "/")
	scope := parts[0]
	if !browserhost.ValidScope(scope) {
		http.Error(w, "Invalid browser scope", 400)
		return
	}
	c.importBrowserStreams(scope)
	if len(parts) == 2 && parts[1] == "action" {
		if r.Method != http.MethodPost {
			w.WriteHeader(405)
			return
		}
		var command browserhost.Command
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&command) != nil {
			http.Error(w, "Invalid browser command", 400)
			return
		}
		ctx, stop := context.WithTimeout(r.Context(), 20*time.Second)
		defer stop()
		value, e := c.browserStreams.Action(ctx, scope, command)
		if e != nil {
			http.Error(w, e.Error(), 409)
			return
		}
		browserhost.WriteJSON(w, value)
		return
	}
	id, op := "", ""
	if len(parts) > 1 {
		id = parts[1]
	}
	if len(parts) > 2 {
		op = parts[2]
	}
	if len(parts) > 3 {
		http.NotFound(w, r)
		return
	}
	c.browserStreams.Serve(w, r, scope, id, op)
}
func (c *Companion) nativeBrowserRoom(id string) (*browserhost.Tab, error) {
	if c.browserStreams == nil {
		return nil, browserhost.ErrUnavailable
	}
	scope := browserhost.ScopeForNative(id)
	if room, ok := c.browserStreams.Get(scope, id); ok {
		return room, nil
	}
	c.mu.Lock()
	exists := c.browserTabs[id] != nil
	c.mu.Unlock()
	if !exists {
		return nil, errors.New("Browser tab not found")
	}
	ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
	defer stop()
	return c.browserStreams.Ensure(ctx, scope, id, "")
}
func (c *Companion) browserNativeMayInput(id string) bool {
	if c.browserStreams == nil {
		return true
	}
	r, ok := c.browserStreams.Get(browserhost.ScopeForNative(id), id)
	if !ok {
		return false
	}
	c.mu.Lock()
	rect, scale := c.browserRect, c.browserScale
	c.mu.Unlock()
	return r.TryNativeInput(browserhost.Viewport{Width: int(rect.Width), Height: int(rect.Height), Scale: scale})
}
func (c *Companion) browserNativeControl(id string, take bool) error {
	r, e := c.nativeBrowserRoom(id)
	if e != nil {
		return e
	}
	ctx, stop := context.WithTimeout(context.Background(), 8*time.Second)
	defer stop()
	c.mu.Lock()
	rect, scale := c.browserRect, c.browserScale
	c.mu.Unlock()
	if take {
		return r.NativeTake(ctx, browserhost.Viewport{Width: int(rect.Width), Height: int(rect.Height), Scale: scale})
	}
	return r.NativeRelease(ctx)
}

type nativeBrowserSource struct {
	c         *Companion
	id, scope string
}

func (n *nativeBrowserSource) Page(ctx context.Context) (browserhost.Page, error) {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	_, tabs := n.c.browserState()
	for _, t := range tabs {
		if t.ID == n.id {
			return browserhost.Page{ID: t.ID, URL: t.URL, Title: t.Title, CanGoBack: t.CanGoBack, CanGoForward: t.CanGoForward}, nil
		}
	}
	return browserhost.Page{}, errors.New("Browser tab closed")
}
func (n *nativeBrowserSource) Alive() bool {
	n.c.mu.Lock()
	defer n.c.mu.Unlock()
	return n.c.browserTabs[n.id] != nil
}
func (n *nativeBrowserSource) Snapshot(ctx context.Context) ([]byte, error) {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	return n.c.browserStreamSnapshot(ctx, n.id)
}
func (n *nativeBrowserSource) Input(ctx context.Context, kind string, p map[string]any) error {
	browserhost.PrepareInput(kind, p)
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	return n.c.browserStreamInput(n.id, kind, p)
}
func (n *nativeBrowserSource) Resize(ctx context.Context, v browserhost.Viewport) error {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	return n.c.browserStreamResize(n.id, v)
}
func (n *nativeBrowserSource) Viewed(value bool) error {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	return n.c.browserStreamViewed(n.id, value)
}
func (n *nativeBrowserSource) AgentActivity(value bool) error {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	return n.c.browserStreamAgent(n.id, value)
}
func (n *nativeBrowserSource) Control(actor *browserhost.Actor) error {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	n.c.mu.Lock()
	tab := n.c.browserTabs[n.id]
	if tab != nil && actor != nil {
		tab.streamForeign = !actor.Native
	}
	n.c.mu.Unlock()
	if tab == nil {
		return browserhost.ErrUnavailable
	}
	kind := 0
	if actor != nil {
		kind = 2
		if actor.Native {
			kind = 1
		} else if actor.Kind == "agent" {
			kind = 3
		}
	}
	if e := n.c.browserStreamControl(n.id, kind); e != nil {
		return e
	}
	n.c.browserLayout()
	return nil
}
func (n *nativeBrowserSource) Action(ctx context.Context, command browserhost.Command) (any, error) {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	data, _ := json.Marshal(command)
	var c browserControlCommand
	if json.Unmarshal(data, &c) != nil {
		return nil, errors.New("Invalid browser command")
	}
	c.ID = n.id
	if strings.HasPrefix(n.scope, "chat-") {
		c.SessionID = strings.TrimPrefix(n.scope, "chat-")
	}
	return n.c.runBrowserControl(c)
}
func (n *nativeBrowserSource) Cursor(ctx context.Context, point *browserhost.Point) (any, error) {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	p, _ := json.Marshal(point)
	text, e := n.c.browserEvaluate(n.id, "JSON.stringify("+browserhost.CursorExpression(string(p))+")")
	if e != nil {
		return nil, e
	}
	return json.RawMessage(text), nil
}
func (n *nativeBrowserSource) Close() error {
	n.c.bridgeMu.Lock()
	defer n.c.bridgeMu.Unlock()
	n.c.browserClose(n.id)
	return nil
}
