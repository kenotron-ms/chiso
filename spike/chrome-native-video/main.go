// An isolated native-encoded-video experiment, not a production Chiso endpoint.
package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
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

func connect() (*rpc, error) {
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
		if address != "" {
			return nil, errors.New("Multiple targets")
		}
		if !strings.HasPrefix(t.URL, "http://127.0.0.1:18880/source") {
			return nil, errors.New("Unexpected page")
		}
		address = t.WebSocketDebuggerURL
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
	c.conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	c.conn.SetReadDeadline(time.Now().Add(3 * time.Second))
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
	fragments       atomic.Uint64
	bytes           atomic.Uint64
	lastFragment    atomic.Int64
	gap             atomic.Int64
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
		c, e := connect()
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
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		ws.SetReadLimit(1024)
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				return
			}
		}
	}()
	c, e := connect()
	if e != nil {
		ws.WriteJSON(map[string]any{"type": "error", "message": "Browser starting"})
		return
	}
	defer c.conn.Close()
	_, _ = c.call("Page.bringToFront", map[string]any{})
	_, _ = c.call("Emulation.setDeviceMetricsOverride", map[string]any{"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": false})
	started, e := c.call("Page.startScreenRecording", map[string]any{"audio": false, "maxWidth": 1280, "maxHeight": 720, "frameRate": 30})
	if e != nil {
		ws.WriteJSON(map[string]any{"type": "error", "message": "Native recording unavailable"})
		return
	}
	var handle struct{ Stream string }
	if json.Unmarshal(started, &handle) != nil || handle.Stream == "" {
		return
	}
	defer func() {
		c.call("Page.stopScreenRecording", map[string]any{})
		c.call("IO.close", map[string]any{"handle": handle.Stream})
	}()
	var pending, init, fragment []byte
	offset := 0
	initialized := false
	write := func(kind int, b []byte) error {
		ws.SetWriteDeadline(time.Now().Add(3 * time.Second))
		return ws.WriteMessage(kind, b)
	}
	for {
		select {
		case <-closed:
			return
		case <-time.After(25 * time.Millisecond):
		}
		data, e := c.call("IO.read", map[string]any{"handle": handle.Stream, "offset": offset, "size": 262144})
		if e != nil {
			if strings.Contains(e.Error(), "Read failed") {
				continue
			}
			return
		}
		var chunk struct {
			Data               string
			Base64Encoded, EOF bool
		}
		if json.Unmarshal(data, &chunk) != nil {
			return
		}
		b := []byte(chunk.Data)
		if chunk.Base64Encoded {
			b, e = base64.StdEncoding.DecodeString(chunk.Data)
			if e != nil {
				return
			}
		}
		offset += len(b)
		pending = append(pending, b...)
		for len(pending) >= 8 {
			size := uint64(binary.BigEndian.Uint32(pending[:4]))
			header := 8
			if size == 1 {
				if len(pending) < 16 {
					break
				}
				size = binary.BigEndian.Uint64(pending[8:16])
				header = 16
			}
			if size < uint64(header) || size > 16<<20 {
				return
			}
			if uint64(len(pending)) < size {
				break
			}
			box := append([]byte(nil), pending[:int(size)]...)
			kind := string(box[4:8])
			pending = pending[int(size):]
			switch kind {
			case "ftyp":
				init = append(init, box...)
			case "moov":
				init = append(init, box...)
				i := strings.Index(string(box), "av1C")
				if i < 0 || i+8 > len(box) {
					return
				}
				config := box[i+4:]
				profile, level := config[1]>>5, config[1]&31
				tier := "M"
				if config[2]&128 != 0 {
					tier = "H"
				}
				depth := 8
				if config[2]&64 != 0 {
					depth = 10
				}
				if config[2]&32 != 0 {
					depth = 12
				}
				codec := fmt.Sprintf("av01.%d.%02d%s.%02d", profile, level, tier, depth)
				meta, _ := json.Marshal(map[string]any{"type": "init", "codec": codec, "width": 1280, "height": 720, "transport": "Native AV1 MP4 over WebSocket"})
				if write(websocket.TextMessage, meta) != nil || write(websocket.BinaryMessage, init) != nil {
					return
				}
				initialized = true
			case "moof":
				fragment = box
			case "mdat":
				if !initialized || len(fragment) == 0 {
					return
				}
				fragment = append(fragment, box...)
				now := time.Now().UnixMilli()
				last := g.lastFragment.Swap(now)
				if last > 0 {
					g.gap.Store(now - last)
				}
				g.fragments.Add(1)
				g.bytes.Add(uint64(len(fragment)))
				if write(websocket.BinaryMessage, fragment) != nil {
					return
				}
				fragment = nil
			}
		}
	}
}

func main() {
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
		jsonReply(w, map[string]any{"viewing": g.viewing.Load(), "inputs": g.inputs.Load(), "fragments": g.fragments.Load(), "bytes": g.bytes.Load(), "lastFragmentGapMs": g.gap.Load()})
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
			c.SetWriteDeadline(time.Now().Add(3 * time.Second))
			if c.WriteJSON(map[string]any{"id": msg.ID, "error": message}) != nil {
				return
			}
		}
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
	cmd := exec.Command("/usr/bin/chromium", "--headless=new", "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--force-device-scale-factor=1", "--user-data-dir=/tmp/chiso-native-profile", "--window-size=1280,720", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=9222", "http://127.0.0.1:18880/source")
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
