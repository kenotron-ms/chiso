// An isolated native-encoded-video experiment, not a production Chiso endpoint.
package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
)

type rpc struct {
	mu   sync.Mutex
	conn *websocket.Conn
	id   int
}

func connectTarget(path string) (*rpc, error) {
	h := http.Client{Timeout: 2 * time.Second}
	r, e := h.Get("http://127.0.0.1:9222/json/list")
	if e != nil {
		return nil, e
	}
	defer r.Body.Close()
	var tabs []struct{ Type, URL, WebSocketDebuggerURL string }
	if e = json.NewDecoder(r.Body).Decode(&tabs); e != nil {
		return nil, e
	}
	var address string
	for _, t := range tabs {
		if t.Type != "page" {
			continue
		}
		if !strings.HasPrefix(t.URL, "http://127.0.0.1:18880/"+path) {
			continue
		}
		if address != "" {
			return nil, errors.New("Multiple targets")
		}
		address = t.WebSocketDebuggerURL
	}
	if address == "" && path == "producer" {
		request, _ := http.NewRequest("PUT", "http://127.0.0.1:9222/json/new?http://127.0.0.1:18880/producer", nil)
		response, err := h.Do(request)
		if err != nil {
			return nil, err
		}
		defer response.Body.Close()
		if response.StatusCode != 200 {
			return nil, errors.New("Producer creation unavailable")
		}
		var created struct{ WebSocketDebuggerURL string }
		if err = json.NewDecoder(response.Body).Decode(&created); err != nil {
			return nil, err
		}
		address = created.WebSocketDebuggerURL
	}
	if address == "" {
		return nil, errors.New("Browser starting")
	}
	d := websocket.Dialer{HandshakeTimeout: 3 * time.Second}
	c, _, e := d.Dial(address, nil)
	if e != nil {
		return nil, e
	}
	c.SetReadLimit(8 << 20)
	return &rpc{conn: c}, nil
}
func (c *rpc) call(method string, params any) (json.RawMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.id++
	id := c.id
	c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	c.conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	if e := c.conn.WriteJSON(map[string]any{"id": id, "method": method, "params": params}); e != nil {
		return nil, e
	}
	for {
		var r struct {
			ID     int
			Result json.RawMessage
			Error  *struct{ Message string }
		}
		if e := c.conn.ReadJSON(&r); e != nil {
			return nil, e
		}
		if r.ID != id {
			continue
		}
		if r.Error != nil {
			return nil, errors.New(r.Error.Message)
		}
		return r.Result, nil
	}
}

type worker struct {
	password, token string
	controlMu       sync.Mutex
	control         *rpc
	viewing         atomic.Bool
	inputs          atomic.Uint64
	sessions        atomic.Uint64
}

func jsonReply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(v)
}
func (g *worker) authorized(w http.ResponseWriter, r *http.Request) bool {
	c, e := r.Cookie("chiso_native_spike")
	valid := e == nil && subtle.ConstantTimeCompare([]byte(c.Value), []byte(g.token)) == 1
	if h := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "); subtle.ConstantTimeCompare([]byte(h), []byte(g.token)) == 1 {
		valid = true
	}
	for _, protocol := range websocket.Subprotocols(r) {
		if subtle.ConstantTimeCompare([]byte(protocol), []byte("bearer."+g.token)) == 1 {
			valid = true
		}
	}
	if !valid {
		http.Error(w, "Sign in", 401)
		return false
	}
	return true
}
func sameOrigin(r *http.Request) bool {
	if s := r.Header.Get("Origin"); s != "" {
		u, e := url.Parse(s)
		return e == nil && (u.Host == r.Host || s == os.Getenv("PROTOTYPE_PUBLIC_ORIGIN"))
	}
	return true
}
func (g *worker) command(method string, p any) (json.RawMessage, error) {
	g.controlMu.Lock()
	defer g.controlMu.Unlock()
	if g.control == nil {
		c, e := connectTarget("source")
		if e != nil {
			return nil, e
		}
		g.control = c
	}
	result, e := g.control.call(method, p)
	if e != nil {
		g.control.conn.Close()
		g.control = nil
	}
	return result, e
}

func evaluate(c *rpc, expression string) (json.RawMessage, error) {
	b, e := c.call("Runtime.evaluate", map[string]any{"expression": expression, "awaitPromise": true, "userGesture": true, "returnByValue": true})
	if e != nil {
		return nil, e
	}
	var r struct {
		Result           struct{ Value json.RawMessage }
		ExceptionDetails json.RawMessage
	}
	if e = json.Unmarshal(b, &r); e != nil {
		return nil, e
	}
	if len(r.ExceptionDetails) > 0 {
		return nil, errors.New("Capture script failed")
	}
	return r.Result.Value, nil
}

// A local, fixed-range Docker mapping, not a general ICE/TURN deployment.
func advertisedSDP(sdp string) (string, error) {
	ip := os.Getenv("PROTOTYPE_MEDIA_IP")
	var lines []string
	count := 0
	for _, line := range strings.Split(sdp, "\r\n") {
		if strings.HasPrefix(line, "a=candidate:") {
			p := strings.Fields(line)
			if len(p) < 8 || strings.ToLower(p[2]) != "udp" || p[7] != "host" {
				continue
			}
			port, e := strconv.Atoi(p[5])
			if e != nil || port < 56100 || port > 56110 || net.ParseIP(p[4]) == nil {
				continue
			}
			p[4] = ip
			line = strings.Join(p, " ")
			count++
		}
		lines = append(lines, line)
	}
	if count == 0 {
		return "", errors.New("No candidate in the mapped UDP range")
	}
	return strings.Join(lines, "\r\n"), nil
}

func (g *worker) media(w http.ResponseWriter, r *http.Request) {
	if !g.authorized(w, r) {
		return
	}
	if !g.viewing.CompareAndSwap(false, true) {
		http.Error(w, "One viewer in this spike", 409)
		return
	}
	defer g.viewing.Store(false)
	u := websocket.Upgrader{CheckOrigin: sameOrigin, Subprotocols: []string{"chiso-native"}}
	ws, e := u.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(96 << 10)
	fail := func(e error) {
		log.Printf("Live capture: %v", e)
		ws.SetWriteDeadline(time.Now().Add(3 * time.Second))
		ws.WriteJSON(map[string]string{"type": "error", "message": "Live capture unavailable"})
	}
	target, e := connectTarget("source")
	if e != nil {
		fail(e)
		return
	}
	defer target.conn.Close()
	// Resize the real headless window before the capture controller can select it.
	bounds, e := target.call("Browser.getWindowForTarget", map[string]any{})
	if e != nil {
		fail(e)
		return
	}
	var window struct{ WindowID int }
	json.Unmarshal(bounds, &window)
	if _, e = target.call("Browser.setWindowBounds", map[string]any{"windowId": window.WindowID, "bounds": map[string]any{"width": 1280, "height": 900}}); e != nil {
		fail(e)
		return
	}
	if _, e = target.call("Emulation.setDeviceMetricsOverride", map[string]any{"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": false}); e != nil {
		fail(e)
		return
	}
	c, e := connectTarget("producer")
	if e != nil {
		fail(e)
		return
	}
	defer c.conn.Close()
	defer evaluate(c, "window.stopSession?.();true")
	if _, e = c.call("Page.bringToFront", map[string]any{}); e != nil {
		fail(e)
		return
	}
	// Wait for this newly created document; no capture command is replayed.
	loaded := false
	for i := 0; i < 30; i++ {
		v, err := evaluate(c, "typeof window.makeOffer === 'function'")
		if err == nil && string(v) == "true" {
			loaded = true
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !loaded {
		fail(errors.New("Producer document not ready"))
		return
	}
	b, e := evaluate(c, "window.makeOffer()")
	if e != nil {
		fail(e)
		return
	}
	var offer struct {
		Type, SDP string
		Settings  json.RawMessage
	}
	if e = json.Unmarshal(b, &offer); e != nil {
		fail(e)
		return
	}
	if _, e = target.call("Page.bringToFront", map[string]any{}); e != nil {
		fail(e)
		return
	}
	if _, e = target.call("Emulation.setDeviceMetricsOverride", map[string]any{"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": false}); e != nil {
		fail(e)
		return
	}
	offer.SDP, e = advertisedSDP(offer.SDP)
	if e != nil {
		fail(e)
		return
	}
	ws.SetWriteDeadline(time.Now().Add(3 * time.Second))
	if ws.WriteJSON(map[string]any{"type": "offer", "sdp": offer.SDP, "settings": offer.Settings, "viewport": map[string]int{"width": 1280, "height": 720}}) != nil {
		return
	}
	ws.SetReadDeadline(time.Now().Add(15 * time.Second))
	var answer struct{ Type, SDP string }
	if ws.ReadJSON(&answer) != nil {
		return
	}
	if answer.Type != "answer" || len(answer.SDP) > 64<<10 {
		return
	}
	encoded, _ := json.Marshal(answer.SDP)
	if _, e = evaluate(c, "window.acceptAnswer("+string(encoded)+")"); e != nil {
		fail(e)
		return
	}
	g.sessions.Add(1)
	ws.SetReadDeadline(time.Time{})
	for {
		if _, _, e = ws.ReadMessage(); e != nil {
			return
		}
	}
}

func main() {
	if ip := net.ParseIP(os.Getenv("PROTOTYPE_MEDIA_IP")); ip == nil || ip.To4() == nil {
		log.Fatal("Set a concrete PROTOTYPE_MEDIA_IP")
	}
	g := &worker{password: os.Getenv("PROTOTYPE_PASSWORD"), token: rand.Text()}
	if len(g.password) < 24 {
		log.Fatal("Set PROTOTYPE_PASSWORD")
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { jsonReply(w, map[string]bool{"ok": true}) })
	mux.HandleFunc("POST /login", func(w http.ResponseWriter, r *http.Request) {
		if !sameOrigin(r) || r.Header.Get("X-Prototype-Request") != "1" {
			http.Error(w, "Invalid request", 403)
			return
		}
		var b struct{ Password string }
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&b) != nil || subtle.ConstantTimeCompare([]byte(b.Password), []byte(g.password)) != 1 {
			http.Error(w, "Sign-in failed", 401)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "chiso_native_spike", Value: g.token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"})
		jsonReply(w, map[string]any{"ok": true, "token": g.token})
	})
	mux.HandleFunc("GET /media", g.media)
	mux.HandleFunc("GET /state", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		jsonReply(w, map[string]any{"viewing": g.viewing.Load(), "inputs": g.inputs.Load(), "sessions": g.sessions.Load()})
	})
	mux.HandleFunc("GET /inspect", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		x, e := g.command("Runtime.evaluate", map[string]any{"expression": "JSON.stringify({id:pageIdentity,ticks,draft:document.getElementById('draft').value,y:scrollY})", "returnByValue": true})
		if e != nil {
			http.Error(w, "Browser unavailable", 503)
			return
		}
		jsonReply(w, json.RawMessage(x))
	})
	mux.HandleFunc("GET /control", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		u := websocket.Upgrader{CheckOrigin: sameOrigin, Subprotocols: []string{"chiso-native"}}
		c, e := u.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		defer c.Close()
		c.SetReadLimit(16 << 10)
		for {
			var msg struct {
				ID     int
				Type   string
				Params json.RawMessage
			}
			if c.ReadJSON(&msg) != nil {
				return
			}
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
			default:
				return
			}
			_, e := g.command(method, msg.Params)
			g.inputs.Add(1)
			message := ""
			if e != nil {
				message = "Input unconfirmed"
			}
			c.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if c.WriteJSON(map[string]any{"id": msg.ID, "error": message}) != nil {
				return
			}
		}
	})
	mux.HandleFunc("GET /producer", func(w http.ResponseWriter, r *http.Request) {
		host, _, _ := net.SplitHostPort(r.RemoteAddr)
		if host != "127.0.0.1" && host != "::1" {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, "/prototype/public/producer.html")
	})
	mux.HandleFunc("GET /producer.js", func(w http.ResponseWriter, r *http.Request) {
		host, _, _ := net.SplitHostPort(r.RemoteAddr)
		if host != "127.0.0.1" && host != "::1" {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, "/prototype/public/producer.js")
	})
	mux.HandleFunc("GET /source", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "/prototype/public/source.html") })
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" && r.Method != "HEAD" {
			http.Error(w, "Method not allowed", 405)
			return
		}
		files := map[string]string{"/": "index.html", "/client.js": "client.js", "/style.css": "style.css"}
		f, ok := files[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Referrer-Policy", "no-referrer")
		http.ServeFile(w, r, "/prototype/public/"+f)
	})
	server := &http.Server{Addr: ":18880", Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() { log.Fatal(server.ListenAndServe()) }()
	cmd := exec.Command("/usr/bin/chromium", "--headless=new", "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--force-device-scale-factor=1", "--user-data-dir=/tmp/chiso-live-profile", "--window-size=1280,720", "--screen-info={1280x720}", "--disable-extensions", "--disable-features=WebRtcHideLocalIpsWithMdns", "--auto-select-tab-capture-source-by-title=Field notes", "--enable-usermedia-screen-capturing", "--allow-http-screen-capture", "--autoplay-policy=no-user-gesture-required", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=9222", "http://127.0.0.1:18880/source")
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/home/neko", "LANG=C.UTF-8", "XDG_RUNTIME_DIR=/tmp/runtime-neko"}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Stdout = os.Stderr
	cmd.Stderr = os.Stderr
	if e := cmd.Start(); e != nil {
		log.Fatal(e)
	}
	time.AfterFunc(2*time.Hour, func() { log.Print("Prototype time limit reached"); os.Exit(0) })
	log.Printf("Headless Chromium started, pid %d", cmd.Process.Pid)
	log.Fatal(cmd.Wait())
}
