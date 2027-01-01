// Standalone browser-streaming spike. No installed Chiso server or human profile is used.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"github.com/anchorbrowser/govnc"
	"github.com/gorilla/websocket"
	"image/jpeg"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

type worker struct {
	native                               nativeBrowser
	password, token                      string
	controlMu                            sync.Mutex
	control                              *rpc
	room                                 *browserRoom
	server                               *govnc.Server
	viewing                              atomic.Bool
	viewers                              atomic.Int64
	inputs, sessions, frames, frameBytes atomic.Uint64
	frameW, frameH                       atomic.Int64
}

// Native is an opt-in standalone Wails harness. The method names intentionally
// retain the spike's existing command vocabulary; this is not a public CDP API.
type nativeBrowser interface {
	command(string, any) (json.RawMessage, error)
	capture(context.Context, *worker)
	close()
	routes(*http.ServeMux, *worker)
}

var newNativeBrowser func(string) nativeBrowser

var sourceOrigin, debugAddress, publicDir string

func env(k, d string) string {
	if s := os.Getenv(k); s != "" {
		return s
	}
	return d
}
func jsonReply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(v)
}
func sameOrigin(r *http.Request) bool {
	if s := r.Header.Get("Origin"); s != "" {
		u, e := url.Parse(s)
		return e == nil && u.Host == r.Host
	}
	return true
}
func (g *worker) authorized(w http.ResponseWriter, r *http.Request) bool {
	c, e := r.Cookie("chiso_govnc_spike")
	valid := e == nil && subtle.ConstantTimeCompare([]byte(c.Value), []byte(g.token)) == 1
	if h := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "); subtle.ConstantTimeCompare([]byte(h), []byte(g.token)) == 1 {
		valid = true
	}
	for _, p := range websocket.Subprotocols(r) {
		if subtle.ConstantTimeCompare([]byte(p), []byte("bearer."+g.token)) == 1 {
			valid = true
		}
	}
	if !valid {
		http.Error(w, "Sign in", 401)
	}
	return valid
}
func (g *worker) command(method string, p any) (json.RawMessage, error) {
	nativeKeyCommands(method, p)
	if g.native != nil {
		return g.native.command(method, p)
	}
	g.controlMu.Lock()
	defer g.controlMu.Unlock()
	if g.control == nil {
		c, e := connectTarget("source")
		if e != nil {
			return nil, e
		}
		g.control = c
	}
	r, e := g.control.call(method, p)
	if e != nil {
		g.control.close()
		g.control = nil
	}
	return r, e
}
func (g *worker) capture(ctx context.Context) {
	if g.native != nil {
		g.native.capture(ctx, g)
		return
	}
	var c *rpc
	for ctx.Err() == nil {
		p, e := connectTarget("source")
		if e == nil {
			c = p
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if c == nil {
		return
	}
	defer c.close()
	active := false
	t := time.NewTicker(100 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			want := g.viewers.Load() > 0
			if want != active {
				method := "Page.stopScreencast"
				params := map[string]any{}
				if want {
					method = "Page.startScreencast"
					params = map[string]any{"format": "jpeg", "quality": 85, "maxWidth": 3840, "maxHeight": 2160, "everyNthFrame": 1}
				}
				if _, e := c.call(method, params); e != nil {
					log.Print(e)
					continue
				}
				active = want
				g.viewing.Store(active)
			}
		case m := <-c.events:
			if m.Method != "Page.screencastFrame" {
				continue
			}
			var f struct{ Data string }
			if json.Unmarshal(m.Params, &f) != nil {
				continue
			}
			b, e := base64.StdEncoding.DecodeString(f.Data)
			if e != nil {
				continue
			}
			cfg, e := jpeg.DecodeConfig(bytes.NewReader(b))
			if e != nil {
				continue
			}
			g.frameW.Store(int64(cfg.Width))
			g.frameH.Store(int64(cfg.Height))
			g.frames.Add(1)
			g.frameBytes.Add(uint64(len(b)))
			g.server.Publish(govnc.Frame{JPEG: b, Width: cfg.Width, Height: cfg.Height})
		}
	}
}
func main() {
	prototypeEntry()
}

func runPrototype() {
	port := env("PROTOTYPE_PORT", "18900")
	debugPort := env("PROTOTYPE_CDP_PORT", "9222")
	// Reject collisions before launching a browser or attaching CDP.
	ports := []string{port}
	if newNativeBrowser == nil {
		ports = append(ports, debugPort)
	}
	for _, p := range ports {
		probe, e := net.Listen("tcp", "127.0.0.1:"+p)
		if e != nil {
			log.Fatal("Prototype port unavailable: ", p)
		}
		probe.Close()
	}
	sourceOrigin = "http://127.0.0.1:" + port
	debugAddress = "http://127.0.0.1:" + debugPort
	publicDir = env("PROTOTYPE_PUBLIC_DIR", "/prototype/public")
	g := &worker{password: os.Getenv("PROTOTYPE_PASSWORD"), token: rand.Text()}
	if len(g.password) < 24 {
		log.Fatal("Set a room password")
	}
	g.room = newBrowserRoom(g)
	if newNativeBrowser != nil {
		g.native = newNativeBrowser(sourceOrigin + "/source")
	}
	var e error
	g.server, e = govnc.NewServer(govnc.Options{Name: "Chiso browser", Width: 1280, Height: 720, MaxSessions: 4, OnSession: g.sessionHooks})
	if e != nil {
		log.Fatal(e)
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
		http.SetCookie(w, &http.Cookie{Name: "chiso_govnc_spike", Value: g.token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"})
		id, proof := g.room.registerClient()
		jsonReply(w, map[string]any{"token": g.token, "clientID": id, "clientProof": proof, "hostOS": runtime.GOOS})
	})
	mux.HandleFunc("POST /register", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		if !sameOrigin(r) || r.Header.Get("X-Prototype-Request") != "1" {
			http.Error(w, "Invalid request", 403)
			return
		}
		id, proof := g.room.registerClient()
		jsonReply(w, map[string]any{"token": g.token, "clientID": id, "clientProof": proof, "hostOS": runtime.GOOS})
	})
	mux.HandleFunc("GET /control", g.room.serveControl)
	mux.HandleFunc("GET /rfb", g.serveVNC)
	cursor := &cursorReader{}
	if g.native != nil {
		cursor.native = func(expression string) (json.RawMessage, error) {
			return g.command("Runtime.evaluate", map[string]any{"expression": expression, "world": "cursor"})
		}
	}
	mux.HandleFunc("GET /cursor", func(w http.ResponseWriter, r *http.Request) {
		if g.authorized(w, r) {
			cursor.serve(w, r)
		}
	})
	mux.HandleFunc("GET /inspect", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		v, e := g.command("Runtime.evaluate", map[string]any{"expression": `JSON.stringify({id:window.pageIdentity,ticks:window.ticks,rafFrames:window.rafFrames,hidden:document.hidden,draft:document.getElementById('draft')?.value,y:scrollY,selectionStart:document.getElementById('draft')?.selectionStart,selectionEnd:document.getElementById('draft')?.selectionEnd,rect:document.getElementById('draft')?.getBoundingClientRect().toJSON(),linkRect:document.getElementById('jump')?.getBoundingClientRect().toJSON(),selectedText:getSelection().toString(),dpr:devicePixelRatio,width:innerWidth,height:innerHeight})`, "returnByValue": true})
		if e != nil {
			http.Error(w, "Page unavailable", 503)
			return
		}
		jsonReply(w, json.RawMessage(v))
	})
	mux.HandleFunc("GET /state", func(w http.ResponseWriter, r *http.Request) {
		if !g.authorized(w, r) {
			return
		}
		v, e := g.command("Page.getNavigationHistory", map[string]any{})
		if e != nil {
			http.Error(w, "Page unavailable", 503)
			return
		}
		jsonReply(w, map[string]any{"history": json.RawMessage(v), "frames": g.frames.Load(), "bytes": g.frameBytes.Load(), "width": g.frameW.Load(), "height": g.frameH.Load(), "viewing": g.viewing.Load()})
	})
	files := map[string]string{"/": "index.html", "/client.js": "client.js", "/style.css": "style.css", "/rfb.js": "rfb.js", "/input.js": "input.js", "/cursor.js": "cursor.js", "/guacamole-keyboard.js": "guacamole-keyboard.js", "/source": "source.html", "/scroll-fixture": "scroll-fixture.html", "/THIRD_PARTY_NOTICES.txt": "THIRD_PARTY_NOTICES.txt", "/novnc-LICENSE.txt": "novnc-LICENSE.txt"}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		f, ok := files[r.URL.Path]
		if !ok || r.Method != "GET" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Referrer-Policy", "no-referrer")
		http.ServeFile(w, r, filepath.Join(publicDir, f))
	})
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if g.native != nil {
		g.native.routes(mux, g)
	}
	server := &http.Server{Addr: "127.0.0.1:" + port, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	if os.Getenv("PROTOTYPE_CONTAINER") == "1" {
		server.Addr = ":" + port
	}
	go func() {
		if e := server.ListenAndServe(); e != nil && !errors.Is(e, http.ErrServerClosed) {
			log.Print(e)
			cancel()
		}
	}()
	if g.native != nil {
		go g.capture(ctx)
		go func() { time.Sleep(2 * time.Hour); cancel() }()
		<-ctx.Done()
		server.Close()
		g.native.close()
		return
	}
	profile, e := os.MkdirTemp("", "chiso-govnc-")
	if e != nil {
		log.Fatal(e)
	}
	defer os.RemoveAll(profile)
	binary := env("PROTOTYPE_CHROMIUM", "/usr/bin/chromium")
	if runtime.GOOS == "darwin" {
		binary = env("PROTOTYPE_CHROMIUM", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
	}
	cmd := exec.Command(binary, "--headless=new", "--no-sandbox", "--no-first-run", "--disable-sync", "--disable-extensions", "--force-device-scale-factor=2", "--user-data-dir="+profile, "--window-size=1280,720", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port="+debugPort, sourceOrigin+"/source")
	cmd.Stdout = os.Stderr
	cmd.Stderr = os.Stderr
	if e = cmd.Start(); e != nil {
		log.Fatal(e)
	}
	go g.capture(ctx)
	go func() { time.Sleep(4 * time.Hour); cancel() }()
	go func() { <-ctx.Done(); g.command("Browser.close", map[string]any{}); server.Close(); cmd.Process.Kill() }()
	cmd.Wait()
	cancel()
}
