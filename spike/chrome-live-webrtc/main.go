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
	room            *browserRoom
	frameRate       int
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
	base := 56100
	if raw := os.Getenv("PROTOTYPE_PUBLIC_UDP_BASE"); raw != "" {
		n, e := strconv.Atoi(raw)
		if e != nil || n < 1024 || n > 65525 {
			return "", errors.New("Invalid public UDP base")
		}
		base = n
	}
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
			p[5] = strconv.Itoa(base + port - 56100)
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

func main() {
	if upstream := os.Getenv("PROTOTYPE_CURSOR_PROXY_UPSTREAM"); upstream != "" {
		log.Fatal(serveCursorProxy(upstream))
		return
	}
	if ip := net.ParseIP(os.Getenv("PROTOTYPE_MEDIA_IP")); ip == nil || ip.To4() == nil {
		log.Fatal("Set a concrete PROTOTYPE_MEDIA_IP")
	}
	g := &worker{password: os.Getenv("PROTOTYPE_PASSWORD"), token: rand.Text(), frameRate: 30}
	if raw := os.Getenv("PROTOTYPE_FPS"); raw != "" {
		n, e := strconv.Atoi(raw)
		if e != nil || (n != 30 && n != 60) {
			log.Fatal("PROTOTYPE_FPS must be 30 or 60")
		}
		g.frameRate = n
	}
	if len(g.password) < 24 {
		log.Fatal("Set PROTOTYPE_PASSWORD")
	}
	g.room = newBrowserRoom(g)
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
		id, proof := g.room.registerClient()
		jsonReply(w, map[string]any{"ok": true, "token": g.token, "clientID": id, "clientProof": proof})
	})
	cursorObserver := &cursorReader{}
	mux.HandleFunc("GET /cursor", func(w http.ResponseWriter, r *http.Request) {
		if g.authorized(w, r) {
			cursorObserver.serve(w, r)
		}
	})
	mux.HandleFunc("GET /media", g.room.serveMedia)
	mux.HandleFunc("GET /capture-stats", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		g.room.mu.Lock()
		producer := g.room.producer
		g.room.mu.Unlock()
		if producer == nil {
			http.Error(w, "No capture", 503)
			return
		}
		v, err := evaluate(producer, "window.captureStats()")
		if err != nil {
			http.Error(w, "Capture unavailable", 503)
			return
		}
		jsonReply(w, json.RawMessage(v))
	})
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
		x, e := g.command("Runtime.evaluate", map[string]any{"expression": "JSON.stringify({id:pageIdentity,ticks,rafFrames:window.rafFrames,draft:document.getElementById('draft').value,y:scrollY,selectionStart:document.getElementById('draft').selectionStart,selectionEnd:document.getElementById('draft').selectionEnd,selectedText:getSelection().toString(),rect:document.getElementById('draft').getBoundingClientRect().toJSON(),linkRect:document.getElementById('jump')?.getBoundingClientRect().toJSON(),focused:document.activeElement.id,focusLosses:window.focusLosses,dpr:devicePixelRatio,width:innerWidth,height:innerHeight})", "returnByValue": true})
		if e != nil {
			http.Error(w, "Browser unavailable", 503)
			return
		}
		var snapshot struct {
			Result           struct{ Value *string }
			ExceptionDetails json.RawMessage
		}
		if json.Unmarshal(x, &snapshot) != nil || snapshot.Result.Value == nil || len(snapshot.ExceptionDetails) > 0 {
			http.Error(w, "Page loading", 503)
			return
		}
		jsonReply(w, json.RawMessage(x))
	})
	mux.HandleFunc("GET /control", g.room.serveControl)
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
		files := map[string]string{"/": "index.html", "/client.js": "client.js", "/style.css": "style.css", "/input.js": "input.js", "/cursor.js": "cursor.js", "/guacamole-keyboard.js": "guacamole-keyboard.js", "/THIRD_PARTY_NOTICES.txt": "THIRD_PARTY_NOTICES.txt"}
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
	cmd := exec.Command("/usr/bin/chromium", "--headless=new", "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--force-device-scale-factor=2", "--user-data-dir=/tmp/chiso-live-profile", "--window-size=1280,720", "--screen-info={1280x720}", "--disable-extensions", "--disable-features=WebRtcHideLocalIpsWithMdns", "--auto-select-tab-capture-source-by-title=Field notes", "--enable-usermedia-screen-capturing", "--allow-http-screen-capture", "--autoplay-policy=no-user-gesture-required", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=9222", "http://127.0.0.1:18880/source")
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
