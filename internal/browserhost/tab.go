package browserhost

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"image/jpeg"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/anchorbrowser/govnc"
	"github.com/coder/websocket"
)

type State struct {
	Page
	Type       string   `json:"type"`
	Owner      *Actor   `json:"owner"`
	Viewport   Viewport `json:"viewport"`
	Host       string   `json:"host"`
	Backend    string   `json:"backend"`
	Generation string   `json:"generation"`
	Error      string   `json:"error,omitempty"`
	Ready      bool     `json:"ready"`
	Viewers    int64    `json:"viewers"`
	Capturing  bool     `json:"capturing"`
}
type viewer struct {
	actor   Actor
	proof   string
	created time.Time
	conn    *websocket.Conn
	out     chan any
	done    chan struct{}
	once    sync.Once
}

func (v *viewer) close() {
	v.once.Do(func() {
		close(v.done)
		if v.conn != nil {
			v.conn.CloseNow()
		}
	})
}
func (v *viewer) send(value any) {
	select {
	case <-v.done:
	case v.out <- value:
	default:
		v.close()
	}
}

type Tab struct {
	mu                  sync.Mutex
	op                  sync.Mutex
	manager             *Manager
	scope               string
	page                Page
	source              Source
	server              *govnc.Server
	clients             map[string]*viewer
	owner               *Actor
	viewport            Viewport
	metrics             bool
	generation          string
	lastError           string
	closed              bool
	ready               bool
	keys                map[string]map[string]any
	buttons             map[string]map[string]any
	cancel              context.CancelFunc
	viewers             atomic.Int64
	nativeViewing       atomic.Bool
	nativePresent       atomic.Bool
	nativePresenceEpoch atomic.Uint64
	stopOnce            sync.Once
	wake                chan struct{}
}

func (t *Tab) start(source Source) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return errors.New("Browser tab closed")
	}
	s, e := govnc.NewServer(govnc.Options{Name: "Chiso browser", Width: 1280, Height: 720, MaxSessions: 4})
	if e != nil {
		return e
	}
	t.source = source
	t.server = s
	t.generation = rand.Text()
	t.keys = map[string]map[string]any{}
	t.buttons = map[string]map[string]any{}
	ctx, cancel := context.WithCancel(context.Background())
	t.cancel = cancel
	t.wake = make(chan struct{}, 1)
	go t.capture(ctx)
	return nil
}
func (t *Tab) State() State { t.mu.Lock(); defer t.mu.Unlock(); return t.stateLocked() }
func (t *Tab) stateLocked() State {
	var owner *Actor
	if t.owner != nil {
		copy := *t.owner
		owner = &copy
	}
	return State{Page: t.page, Type: "state", Owner: owner, Viewport: t.viewport, Host: t.manager.host, Backend: t.manager.kind, Generation: t.generation, Error: t.lastError, Ready: t.ready, Viewers: t.viewers.Load(), Capturing: t.viewers.Load() > 0 || t.nativeViewing.Load()}
}
func (t *Tab) broadcastLocked() {
	s := t.stateLocked()
	for _, v := range t.clients {
		if v.conn != nil {
			v.send(s)
		}
	}
}
func (t *Tab) refresh(ctx context.Context) {
	t.mu.Lock()
	source, id := t.source, t.page.ID
	t.mu.Unlock()
	if source == nil {
		return
	}
	p, e := source.Page(ctx)
	if e != nil {
		return
	}
	p.ID = id
	t.mu.Lock()
	changed := p != t.page
	t.page = p
	t.mu.Unlock()
	if changed {
		t.manager.mu.Lock()
		t.manager.persistLocked()
		t.manager.mu.Unlock()
		t.mu.Lock()
		t.broadcastLocked()
		t.mu.Unlock()
	}
}
func (t *Tab) capture(ctx context.Context) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	viewed := false
	lastMeta := time.Time{}
	var previousFrame []byte
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.wake:
		case <-ticker.C:
		}
		want := t.viewers.Load() > 0 || t.nativeViewing.Load()
		if want != viewed {
			if e := t.source.Viewed(want); e != nil {
				t.setError("Browser capture unavailable")
				ticker.Reset(time.Second)
				continue
			}
			viewed = want
			if viewed {
				ticker.Reset(time.Second / 60)
			} else {
				ticker.Reset(time.Hour)
			}
		}
		if !viewed {
			continue
		}
		if time.Since(lastMeta) > time.Second {
			lastMeta = time.Now()
			c, cancel := context.WithTimeout(ctx, 3*time.Second)
			t.refresh(c)
			cancel()
		}
		c, cancel := context.WithTimeout(ctx, 3*time.Second)
		data, e := t.source.Snapshot(c)
		cancel()
		if e != nil {
			if ctx.Err() == nil {
				t.setError("Browser capture unavailable")
				if source, ok := t.source.(interface{ Alive() bool }); ok && !source.Alive() {
					t.stop(true)
					return
				}
			}
			continue
		}
		if bytes.Equal(previousFrame, data) {
			continue
		}
		previousFrame = data
		cfg, e := jpeg.DecodeConfig(bytes.NewReader(data))
		if e != nil || cfg.Width > 4096 || cfg.Height > 2304 || len(data) > 16<<20 {
			t.setError("Browser frame unavailable")
			continue
		}
		t.setError("")
		t.server.Publish(govnc.Frame{JPEG: data, Width: cfg.Width, Height: cfg.Height})
		t.mu.Lock()
		if !t.ready {
			t.ready = true
			t.broadcastLocked()
		}
		t.mu.Unlock()
	}
}
func (t *Tab) setError(value string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.lastError != value {
		t.lastError = value
		t.broadcastLocked()
	}
}
func (t *Tab) register(name string) (*viewer, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for id, v := range t.clients {
		if v.conn == nil && time.Since(v.created) > time.Minute {
			delete(t.clients, id)
		}
	}
	if len(t.clients) >= 16 {
		return nil, errors.New("Too many browser viewers")
	}
	name = strings.TrimSpace(name)
	if len(name) > 64 {
		name = name[:64]
	}
	if name == "" {
		name = "Web client"
	}
	v := &viewer{actor: Actor{ID: rand.Text(), Name: name, Kind: "human"}, proof: rand.Text(), created: time.Now(), out: make(chan any, 16), done: make(chan struct{})}
	t.clients[v.actor.ID] = v
	return v, nil
}
func (t *Tab) allowed(r *http.Request) *viewer {
	t.mu.Lock()
	defer t.mu.Unlock()
	v := t.clients[r.URL.Query().Get("client")]
	if v == nil {
		return nil
	}
	for _, p := range strings.Split(r.Header.Get("Sec-WebSocket-Protocol"), ",") {
		p = strings.TrimSpace(p)
		if subtle.ConstantTimeCompare([]byte(p), []byte("client."+v.proof)) == 1 {
			return v
		}
	}
	return nil
}
func (t *Tab) rfbSocket(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet || !SameOrigin(r) {
		http.Error(w, "Browser access unavailable", 403)
		return
	}
	v := t.allowed(r)
	if v == nil {
		http.Error(w, "Viewer identity unavailable", 403)
		return
	}
	ws, e := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"chiso-browser"}})
	if e != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(1 << 20)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	t.viewers.Add(1)
	t.signal()
	defer func() { t.viewers.Add(-1); t.signal() }()
	// RFB carries pixels only. All input goes through the separate, owner-fenced
	// control socket; RFB hooks are deliberately absent, including clipboard.
	_ = t.server.ServeConn(ctx, websocket.NetConn(ctx, ws, websocket.MessageBinary))
}
func (t *Tab) controlSocket(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet || !SameOrigin(r) {
		http.Error(w, "Browser access unavailable", 403)
		return
	}
	v := t.allowed(r)
	if v == nil {
		http.Error(w, "Viewer identity unavailable", 403)
		return
	}
	t.mu.Lock()
	joined := v.conn != nil
	count := 0
	for _, x := range t.clients {
		if x.conn != nil {
			count++
		}
	}
	t.mu.Unlock()
	if joined || count >= 4 {
		http.Error(w, "Viewer already connected", 409)
		return
	}
	ws, e := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"chiso-browser"}})
	if e != nil {
		return
	}
	ws.SetReadLimit(20 << 10)
	t.mu.Lock()
	v.conn = ws
	v.send(t.stateLocked())
	t.mu.Unlock()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer func() {
		v.close()
		t.op.Lock()
		defer t.op.Unlock()
		t.mu.Lock()
		delete(t.clients, v.actor.ID)
		mine := t.owner != nil && t.owner.ID == v.actor.ID
		t.mu.Unlock()
		if mine {
			c, stop := context.WithTimeout(context.Background(), 2*time.Second)
			defer stop()
			t.release(c, v.actor.ID)
		}
	}()
	go func() {
		ping := time.NewTicker(10 * time.Second)
		defer ping.Stop()
		for {
			select {
			case <-v.done:
				return
			case <-ctx.Done():
				return
			case <-ping.C:
				c, stop := context.WithTimeout(ctx, 3*time.Second)
				e := ws.Ping(c)
				stop()
				if e != nil {
					v.close()
					return
				}
			case value := <-v.out:
				c, stop := context.WithTimeout(ctx, 3*time.Second)
				b, _ := json.Marshal(value)
				e := ws.Write(c, websocket.MessageText, b)
				stop()
				if e != nil {
					v.close()
					return
				}
			}
		}
	}()
	for {
		_, data, e := ws.Read(ctx)
		if e != nil {
			return
		}
		var msg struct {
			ID     int             `json:"id"`
			Type   string          `json:"type"`
			Params json.RawMessage `json:"params"`
		}
		if json.Unmarshal(data, &msg) != nil {
			return
		}
		var params map[string]any
		if json.Unmarshal(msg.Params, &params) != nil {
			params = map[string]any{}
		}
		c, stop := context.WithTimeout(ctx, 8*time.Second)
		e = t.Control(c, v.actor, msg.Type, params)
		stop()
		errorText := ""
		if e != nil {
			errorText = e.Error()
		}
		v.send(map[string]any{"id": msg.ID, "error": errorText})
	}
}
func (t *Tab) releaseInputs(ctx context.Context) {
	for _, p := range t.keys {
		q := map[string]any{}
		for k, v := range p {
			q[k] = v
		}
		q["type"] = "keyUp"
		q["modifiers"] = 0
		delete(q, "text")
		delete(q, "commands")
		_ = t.source.Input(ctx, "key", q)
	}
	for _, p := range t.buttons {
		q := map[string]any{}
		for k, v := range p {
			q[k] = v
		}
		q["type"] = "mouseReleased"
		q["buttons"] = 0
		_ = t.source.Input(ctx, "mouse", q)
	}
	t.keys = map[string]map[string]any{}
	t.buttons = map[string]map[string]any{}
}
func (t *Tab) release(ctx context.Context, id string) error {
	t.mu.Lock()
	mine := t.owner != nil && t.owner.ID == id
	t.mu.Unlock()
	if !mine {
		return nil
	}
	t.releaseInputs(ctx)
	if e := t.source.Control(nil); e != nil {
		return e
	}
	t.mu.Lock()
	t.owner = nil
	t.metrics = false
	t.broadcastLocked()
	t.mu.Unlock()
	return nil
}
func (t *Tab) Control(ctx context.Context, actor Actor, kind string, p map[string]any) error {
	t.op.Lock()
	defer t.op.Unlock()
	t.mu.Lock()
	closed := t.closed
	t.mu.Unlock()
	if closed {
		return errors.New("Browser tab closed")
	}
	if kind == "releaseControl" {
		return t.release(ctx, actor.ID)
	}
	if kind == "takeControl" {
		data, _ := json.Marshal(p)
		var vp Viewport
		if json.Unmarshal(data, &vp) != nil {
			return errors.New("Invalid browser size")
		}
		vp = vp.Bounded()
		t.releaseInputs(ctx)
		if e := t.source.Control(&actor); e != nil {
			return e
		}
		if e := t.source.Resize(ctx, vp); e != nil {
			_ = t.source.Control(nil)
			t.mu.Lock()
			t.owner = nil
			t.metrics = false
			t.broadcastLocked()
			t.mu.Unlock()
			return errors.New("Browser resize unavailable")
		}
		t.mu.Lock()
		copy := actor
		t.owner = &copy
		t.viewport = vp
		t.metrics = true
		t.broadcastLocked()
		t.mu.Unlock()
		return nil
	}
	t.mu.Lock()
	mine := t.owner != nil && t.owner.ID == actor.ID
	t.mu.Unlock()
	if !mine {
		return ErrControl
	}
	if kind == "resize" {
		b, _ := json.Marshal(p)
		var vp Viewport
		if json.Unmarshal(b, &vp) != nil {
			return errors.New("Invalid browser size")
		}
		vp = vp.Bounded()
		if e := t.source.Resize(ctx, vp); e != nil {
			return e
		}
		t.mu.Lock()
		t.viewport = vp
		t.metrics = true
		t.broadcastLocked()
		t.mu.Unlock()
		return nil
	}
	if kind == "mouse" || kind == "key" || kind == "text" {
		if !ValidInput(kind, p) {
			return errors.New("Invalid browser input")
		}
		if kind == "key" {
			code, _ := p["code"].(string)
			if p["type"] == "keyDown" {
				t.keys[code] = p
			} else if p["type"] == "keyUp" {
				delete(t.keys, code)
			}
		}
		if kind == "mouse" {
			button, _ := p["button"].(string)
			if p["type"] == "mousePressed" {
				t.buttons[button] = p
			} else if p["type"] == "mouseReleased" {
				delete(t.buttons, button)
			}
		}
		if e := t.source.Input(ctx, kind, p); e != nil {
			return errors.New("Input unconfirmed")
		}
		return nil
	}
	command := Command{Action: kind}
	if kind == "navigate" {
		command.URL, _ = p["url"].(string)
		if !ValidURL(command.URL) {
			return errors.New("Use an HTTP or HTTPS address")
		}
	}
	if kind != "navigate" && kind != "back" && kind != "forward" && kind != "reload" {
		return errors.New("Unsupported browser input")
	}
	_, e := t.source.Action(ctx, command)
	if e == nil {
		t.refresh(ctx)
	}
	return e
}
func (t *Tab) AgentAction(ctx context.Context, c Command) (any, error) {
	t.op.Lock()
	defer t.op.Unlock()
	t.mu.Lock()
	closed := t.closed
	t.mu.Unlock()
	if closed {
		return nil, errors.New("Browser tab closed")
	}
	read := c.Action == "inspect" || c.Action == "screenshot"
	t.mu.Lock()
	blocked := !read && t.owner != nil && t.owner.Kind == "human"
	t.mu.Unlock()
	if blocked {
		return nil, errors.New("Browser is controlled by a person")
	}
	if active, ok := t.source.(interface{ AgentActivity(bool) error }); ok {
		if e := active.AgentActivity(true); e != nil {
			return nil, e
		}
		defer active.AgentActivity(false)
	}
	if !read {
		actor := &Actor{ID: "agent:" + t.scope, Name: "Agent", Kind: "agent"}
		if e := t.source.Control(actor); e != nil {
			return nil, e
		}
		t.mu.Lock()
		t.owner = actor
		t.broadcastLocked()
		t.mu.Unlock()
		defer t.release(context.Background(), actor.ID)
	}
	result, e := t.source.Action(ctx, c)
	if e == nil {
		t.refresh(ctx)
	}
	return result, e
}
func (t *Tab) cursor(w http.ResponseWriter, r *http.Request) {
	x, y := 0.0, 0.0
	var e error
	if value := r.URL.Query().Get("x"); value != "" {
		x, e = strconv.ParseFloat(value, 64)
		if e != nil || !(x >= -10000 && x <= 100000) {
			http.Error(w, "Invalid pointer", 400)
			return
		}
	}
	if value := r.URL.Query().Get("y"); value != "" {
		y, e = strconv.ParseFloat(value, 64)
		if e != nil || !(y >= -10000 && y <= 100000) {
			http.Error(w, "Invalid pointer", 400)
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Second)
	defer cancel()
	var point *Point
	if r.URL.Query().Has("x") && r.URL.Query().Has("y") {
		point = &Point{X: x, Y: y}
	}
	value, e := t.source.Cursor(ctx, point)
	if e != nil {
		http.Error(w, "Cursor unavailable", 503)
		return
	}
	WriteJSON(w, value)
}
func (t *Tab) stop(closeSource bool) {
	var source Source
	t.stopOnce.Do(func() {
		t.mu.Lock()
		t.closed = true
		if t.cancel != nil {
			t.cancel()
		}
		for _, v := range t.clients {
			v.close()
		}
		source = t.source
		server := t.server
		t.mu.Unlock()
		if server != nil {
			for _, s := range server.Sessions() {
				s.Close()
			}
		}
	})
	// Closing a native source can remove its manager record; do it after Once
	// has completed so that removal cannot recursively wait on the same Once.
	if closeSource && source != nil {
		t.op.Lock()
		defer t.op.Unlock()
		_ = source.Close()
	}
}
func (t *Tab) signal() {
	select {
	case t.wake <- struct{}{}:
	default:
	}
}
