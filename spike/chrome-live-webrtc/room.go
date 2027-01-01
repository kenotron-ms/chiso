package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

type displaySize struct {
	Width  int     `json:"width"`
	Height int     `json:"height"`
	Scale  float64 `json:"scale"`
}
type roomMember struct {
	id   string
	ws   *websocket.Conn
	out  chan any
	done chan struct{}
	once sync.Once
}

func (m *roomMember) close() { m.once.Do(func() { close(m.done); m.ws.Close() }) }
func (m *roomMember) send(v any) {
	select {
	case <-m.done:
		return
	case m.out <- v:
	default:
		m.close()
	}
}
func (m *roomMember) write() {
	for {
		select {
		case <-m.done:
			return
		case v := <-m.out:
			m.ws.SetWriteDeadline(time.Now().Add(3 * time.Second))
			if m.ws.WriteJSON(v) != nil {
				m.close()
				return
			}
		}
	}
}

type browserRoom struct {
	clients  map[string]string
	mu       sync.Mutex
	g        *worker
	members  map[string]*roomMember
	owner    string
	size     displaySize
	producer *rpc
	keys     map[string]map[string]any
	buttons  map[string]bool
	pointer  map[string]any
}

var memberID = regexp.MustCompile(`^[a-zA-Z0-9_-]{16,100}$`)

func newBrowserRoom(g *worker) *browserRoom {
	return &browserRoom{g: g, clients: map[string]string{}, members: map[string]*roomMember{}, size: displaySize{1280, 720, 1}, keys: map[string]map[string]any{}, buttons: map[string]bool{}, pointer: map[string]any{"x": 0, "y": 0}}
}
func (r *browserRoom) registerClient() (string, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	id, proof := rand.Text(), rand.Text()
	r.clients[id] = proof
	return id, proof
}
func (r *browserRoom) clientAllowed(q *http.Request, id string) bool {
	r.mu.Lock()
	proof := r.clients[id]
	r.mu.Unlock()
	if proof == "" {
		return false
	}
	for _, p := range websocket.Subprotocols(q) {
		if subtle.ConstantTimeCompare([]byte(p), []byte("client."+proof)) == 1 {
			return true
		}
	}
	return false
}
func (r *browserRoom) state() any {
	return map[string]any{"type": "state", "owner": r.owner, "viewport": r.size, "viewers": len(r.members)}
}
func (r *browserRoom) broadcast() {
	state := r.state()
	for _, m := range r.members {
		m.send(state)
	}
}
func (r *browserRoom) metrics() error {
	bounds, e := r.g.command("Browser.getWindowForTarget", map[string]any{})
	if e != nil {
		return e
	}
	var w struct{ WindowID int }
	if json.Unmarshal(bounds, &w) != nil {
		return errors.New("Window unavailable")
	}
	if _, e = r.g.command("Browser.setWindowBounds", map[string]any{"windowId": w.WindowID, "bounds": map[string]any{"width": r.size.Width, "height": r.size.Height + 180}}); e != nil {
		return e
	}
	_, e = r.g.command("Emulation.setDeviceMetricsOverride", map[string]any{"width": r.size.Width, "height": r.size.Height, "deviceScaleFactor": r.size.Scale, "mobile": false})
	return e
}
func (r *browserRoom) producerReady() error {
	if r.producer != nil {
		return nil
	}
	c, e := connectTarget("producer")
	if e != nil {
		return e
	}
	r.producer = c
	for i := 0; i < 30; i++ {
		v, err := evaluate(c, "typeof window.makeOffer === 'function'")
		if err == nil && string(v) == "true" {
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	c.conn.Close()
	r.producer = nil
	return errors.New("Producer unavailable")
}
func (r *browserRoom) configuration(id string) string {
	b, _ := json.Marshal(map[string]any{"id": id, "width": r.size.Width, "height": r.size.Height, "scale": r.size.Scale, "frameRate": r.g.frameRate})
	return string(b)
}
func (r *browserRoom) resize(size displaySize) error {
	if size.Width < 320 {
		size.Width = 320
	}
	if size.Width > 1920 {
		size.Width = 1920
	}
	if size.Height < 200 {
		size.Height = 200
	}
	if size.Height > 1080 {
		size.Height = 1080
	}
	if !(size.Scale >= 1 && size.Scale <= 2) {
		size.Scale = 1
	}
	if r.size == size {
		return nil
	}
	r.size = size
	if e := r.metrics(); e != nil {
		return e
	}
	if r.producer != nil {
		if _, e := evaluate(r.producer, "window.configureCapture("+r.configuration("")+")"); e != nil {
			return e
		}
	}
	// Tab capture may update the web contents' preferred size; restore CSS metrics.
	return r.metrics()
}
func (r *browserRoom) releaseInput() {
	for _, p := range r.keys {
		p["type"] = "keyUp"
		p["modifiers"] = 0
		delete(p, "text")
		delete(p, "autoRepeat")
		r.g.command("Input.dispatchKeyEvent", p)
	}
	r.keys = map[string]map[string]any{}
	for button := range r.buttons {
		r.g.command("Input.dispatchMouseEvent", map[string]any{"type": "mouseReleased", "button": button, "buttons": 0, "clickCount": 1, "x": r.pointer["x"], "y": r.pointer["y"], "modifiers": 0})
	}
	r.buttons = map[string]bool{}
}
func (r *browserRoom) serveMedia(w http.ResponseWriter, q *http.Request) {
	if !r.g.authorized(w, q) {
		return
	}
	id := q.URL.Query().Get("client")
	if !memberID.MatchString(id) || !r.clientAllowed(q, id) {
		http.Error(w, "Client identity required", 400)
		return
	}
	u := websocket.Upgrader{CheckOrigin: sameOrigin, Subprotocols: []string{"chiso-native"}}
	ws, e := u.Upgrade(w, q, nil)
	if e != nil {
		return
	}
	m := &roomMember{id: id, ws: ws, out: make(chan any, 32), done: make(chan struct{})}
	go m.write()
	defer m.close()
	ws.SetReadLimit(96 << 10)
	r.mu.Lock()
	if _, exists := r.members[id]; exists || len(r.members) >= 4 {
		r.mu.Unlock()
		return
	}
	r.members[id] = m
	r.g.viewing.Store(true)
	cleanup := func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.members[id] != m {
			return
		}
		delete(r.members, id)
		if r.owner == id {
			r.releaseInput()
			r.owner = ""
		}
		if r.producer != nil {
			encoded, _ := json.Marshal(id)
			evaluate(r.producer, "window.stopPeer("+string(encoded)+")")
		}
		r.g.viewing.Store(len(r.members) > 0)
		r.broadcast()
	}
	defer cleanup()
	fail := func() { m.send(map[string]string{"type": "error", "message": "Live capture unavailable"}) }
	starting := len(r.members) == 1
	if starting {
		e = r.metrics()
	}
	if e == nil {
		e = r.producerReady()
	}
	if e == nil && starting {
		_, e = r.producer.call("Page.bringToFront", map[string]any{})
	}
	var b json.RawMessage
	if e == nil {
		b, e = evaluate(r.producer, "window.makeOffer("+r.configuration(id)+")")
	}
	if e == nil && starting {
		_, e = r.g.command("Page.bringToFront", map[string]any{})
	}
	if e == nil && starting {
		e = r.metrics()
	}
	var offer struct {
		SDP      string
		Settings json.RawMessage
	}
	if e == nil {
		e = json.Unmarshal(b, &offer)
	}
	if e == nil {
		offer.SDP, e = advertisedSDP(offer.SDP)
	}
	if e != nil {
		r.mu.Unlock()
		fail()
		return
	}
	m.send(map[string]any{"type": "offer", "sdp": offer.SDP, "settings": offer.Settings, "viewport": r.size})
	r.broadcast()
	r.mu.Unlock()
	ws.SetReadDeadline(time.Now().Add(15 * time.Second))
	var answer struct{ Type, SDP string }
	if ws.ReadJSON(&answer) != nil || answer.Type != "answer" || len(answer.SDP) > 64<<10 {
		return
	}
	r.mu.Lock()
	args, _ := json.Marshal(map[string]string{"id": id, "sdp": answer.SDP})
	_, e = evaluate(r.producer, "window.acceptAnswer("+string(args)+")")
	r.mu.Unlock()
	if e != nil {
		return
	}
	r.g.sessions.Add(1)
	ws.SetReadDeadline(time.Time{})
	for {
		if _, _, e = ws.ReadMessage(); e != nil {
			return
		}
	}
}
func (r *browserRoom) serveControl(w http.ResponseWriter, q *http.Request) {
	if !r.g.authorized(w, q) {
		return
	}
	id := q.URL.Query().Get("client")
	if !memberID.MatchString(id) || !r.clientAllowed(q, id) {
		http.Error(w, "Client identity required", 400)
		return
	}
	u := websocket.Upgrader{CheckOrigin: sameOrigin, Subprotocols: []string{"chiso-native"}}
	ws, e := u.Upgrade(w, q, nil)
	if e != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(16 << 10)
	defer func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.owner == id {
			r.releaseInput()
			r.owner = ""
			r.broadcast()
		}
	}()
	for {
		var msg struct {
			ID     int
			Type   string
			Params json.RawMessage
		}
		if ws.ReadJSON(&msg) != nil {
			return
		}
		r.mu.Lock()
		message := ""
		_, joined := r.members[id]
		switch {
		case !joined:
			message = "Browser connecting"
		case msg.Type == "takeControl":
			var size displaySize
			if json.Unmarshal(msg.Params, &size) != nil {
				message = "Invalid display size"
				break
			}
			r.releaseInput()
			r.owner = id
			if r.resize(size) != nil {
				message = "Display resize unavailable"
			}
			r.broadcast()
		case msg.Type == "releaseControl":
			if r.owner == id {
				r.releaseInput()
				r.owner = ""
				r.broadcast()
			}
		case r.owner != id:
			message = "Take control"
		case msg.Type == "resize":
			var size displaySize
			if json.Unmarshal(msg.Params, &size) != nil {
				message = "Invalid display size"
				break
			}
			if r.resize(size) != nil {
				message = "Display resize unavailable"
			}
			r.broadcast()
		default:
			method := ""
			switch msg.Type {
			case "mouse":
				method = "Input.dispatchMouseEvent"
			case "key":
				method = "Input.dispatchKeyEvent"
			case "text":
				method = "Input.insertText"
			case "reset":
				method = "Page.navigate"
				msg.Params = json.RawMessage(`{"url":"http://127.0.0.1:18880/source"}`)
			}
			if method == "" {
				message = "Unsupported input"
				break
			}
			var p map[string]any
			if json.Unmarshal(msg.Params, &p) != nil {
				message = "Invalid input"
				break
			}
			if msg.Type == "key" {
				code, _ := p["code"].(string)
				if p["type"] == "keyDown" {
					r.keys[code] = p
				} else if p["type"] == "keyUp" {
					delete(r.keys, code)
				}
			}
			if msg.Type == "mouse" {
				r.pointer = map[string]any{"x": p["x"], "y": p["y"]}
				button, _ := p["button"].(string)
				if p["type"] == "mousePressed" {
					r.buttons[button] = true
				} else if p["type"] == "mouseReleased" {
					delete(r.buttons, button)
				}
			}
			_, e = r.g.command(method, p)
			r.g.inputs.Add(1)
			if e != nil {
				message = "Input unconfirmed"
			}
		}
		r.mu.Unlock()
		ws.SetWriteDeadline(time.Now().Add(3 * time.Second))
		if ws.WriteJSON(map[string]any{"id": msg.ID, "error": message}) != nil {
			return
		}
	}
}
