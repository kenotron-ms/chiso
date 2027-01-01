// Standalone, loopback-only prototype. This is not Chiso's production server.
package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
)

type lease struct {
	Seen   time.Time
	Active bool
}

type room struct {
	mu               sync.Mutex // Serialize lifecycle transitions with agent commands.
	viewers          map[string]lease
	agents           map[string]time.Time
	unusedSince      time.Time
	state, lastError string
	transitions      int
	cdp              *websocket.Conn
	sequence         int
	password, token  string
	browser          browserGeneration
}

const viewerTTL = 7 * time.Second
const agentTTL = 30 * time.Second
const idleGrace = 3 * time.Second

var validID = regexp.MustCompile(`^[a-zA-Z0-9_-]{16,100}$`)

func reply(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(value)
}

func decode(w http.ResponseWriter, r *http.Request, value any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
	d.DisallowUnknownFields()
	if d.Decode(value) != nil {
		http.Error(w, "Invalid request", 400)
		return false
	}
	return true
}

func (g *room) authorized(w http.ResponseWriter, r *http.Request) bool {
	c, err := r.Cookie("chiso_prototype")
	if err != nil || subtle.ConstantTimeCompare([]byte(c.Value), []byte(g.token)) != 1 {
		http.Error(w, "Sign in", 401)
		return false
	}
	return true
}

func mutation(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("X-Prototype-Request") != "1" {
		http.Error(w, "Invalid request", 403)
		return false
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || u.Host != r.Host || (u.Scheme != "http" && u.Scheme != "https") {
			http.Error(w, "Invalid origin", 403)
			return false
		}
	}
	return true
}

// Each call is against the one page in this prototype room, never a selected
// chat or a target supplied by a viewer. Reconnection never retries an action.
func (g *room) call(method string, params any) (json.RawMessage, error) {
	if g.cdp == nil {
		client := http.Client{Timeout: 2 * time.Second}
		r, err := client.Get("http://127.0.0.1:9222/json/list")
		if err != nil {
			return nil, err
		}
		var targets []struct {
			Type                 string
			WebSocketDebuggerURL string
		}
		err = json.NewDecoder(r.Body).Decode(&targets)
		_ = r.Body.Close()
		if err != nil {
			return nil, err
		}
		var address string
		for _, t := range targets {
			if t.Type != "page" {
				continue
			}
			if address != "" {
				return nil, errors.New("Prototype supports one page")
			}
			address = t.WebSocketDebuggerURL
		}
		if address == "" {
			return nil, errors.New("Browser starting")
		}
		dialer := websocket.Dialer{HandshakeTimeout: 3 * time.Second}
		conn, _, err := dialer.Dial(address, nil)
		if err != nil {
			return nil, err
		}
		conn.SetReadLimit(1 << 20)
		g.cdp = conn
	}
	g.sequence++
	id := g.sequence
	_ = g.cdp.SetWriteDeadline(time.Now().Add(3 * time.Second))
	_ = g.cdp.SetReadDeadline(time.Now().Add(3 * time.Second))
	err := g.cdp.WriteJSON(map[string]any{"id": id, "method": method, "params": params})
	for err == nil {
		var response struct {
			ID     int
			Result json.RawMessage
			Error  *struct{ Message string }
		}
		err = g.cdp.ReadJSON(&response)
		if err != nil {
			break
		}
		if response.ID != id {
			continue
		}
		if response.Error != nil {
			return nil, errors.New(response.Error.Message)
		}
		return response.Result, nil
	}
	_ = g.cdp.Close()
	g.cdp = nil
	return nil, fmt.Errorf("Browser result unconfirmed: %w", err)
}

func (g *room) activity(now time.Time) (int, int) {
	viewers := 0
	for id, l := range g.viewers {
		if now.Sub(l.Seen) > viewerTTL {
			delete(g.viewers, id)
		} else if l.Active {
			viewers++
		}
	}
	for id, at := range g.agents {
		if now.Sub(at) > agentTTL {
			delete(g.agents, id)
		}
	}
	return viewers, len(g.agents)
}

func (g *room) transition(now time.Time) error {
	viewers, agents := g.activity(now)
	wanted := "awake"
	if viewers+agents == 0 {
		if g.unusedSince.IsZero() {
			g.unusedSince = now
		}
		if now.Sub(g.unusedSince) >= idleGrace {
			wanted = "sleeping"
		}
	} else {
		g.unusedSince = time.Time{}
	}
	if wanted == g.state {
		return nil
	}
	signal := syscall.SIGCONT
	if wanted == "sleeping" {
		signal = syscall.SIGSTOP
	}
	if err := g.signalBrowser(signal); err != nil {
		log.Printf("lifecycle %s: %v", wanted, err)
		g.lastError = "Browser unavailable"
		return err
	}
	if wanted == "awake" {
		// Only this room's private virtual display is brought into view.
		if _, err := g.call("Page.bringToFront", map[string]any{}); err != nil {
			return err
		}
		bounds, err := g.call("Browser.getWindowForTarget", map[string]any{})
		if err != nil {
			return err
		}
		var window struct{ WindowID int }
		if err := json.Unmarshal(bounds, &window); err != nil {
			return err
		}
		if _, err := g.call("Browser.setWindowBounds", map[string]any{"windowId": window.WindowID, "bounds": map[string]any{"windowState": "fullscreen"}}); err != nil {
			return err
		}
	}
	g.state = wanted
	g.lastError = ""
	g.transitions++
	log.Printf("room=%s viewers=%d agents=%d", wanted, viewers, agents)
	return nil
}

func (g *room) stateHandler(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	defer g.mu.Unlock()
	v, a := g.activity(time.Now())
	reply(w, map[string]any{"room": "prototype-room", "state": g.state, "viewers": v, "agents": a, "transitions": g.transitions, "error": g.lastError, "idleGraceMs": idleGrace.Milliseconds()})
}

func main() {
	g := &room{viewers: map[string]lease{}, agents: map[string]time.Time{}, state: "starting", password: os.Getenv("PROTOTYPE_PASSWORD"), token: rand.Text()}
	if len(g.password) < 24 {
		log.Fatal("Set a random PROTOTYPE_PASSWORD of at least 24 characters")
	}
	go func() {
		for range time.Tick(time.Second) {
			g.mu.Lock()
			_ = g.transition(time.Now())
			g.mu.Unlock()
		}
	}()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { reply(w, map[string]bool{"ok": true}) })
	mux.HandleFunc("GET /fixture", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, "/prototype/public/fixture.html") })
	mux.HandleFunc("POST /prototype/login", func(w http.ResponseWriter, r *http.Request) {
		if !mutation(w, r) {
			return
		}
		var body struct{ Password string }
		if !decode(w, r, &body) {
			return
		}
		if subtle.ConstantTimeCompare([]byte(body.Password), []byte(g.password)) != 1 {
			http.Error(w, "Sign-in failed", 401)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "chiso_prototype", Value: g.token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
		reply(w, map[string]bool{"ok": true})
	})
	protected := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if g.authorized(w, r) {
				h(w, r)
			}
		}
	}
	mux.HandleFunc("GET /prototype/state", protected(g.stateHandler))
	mux.HandleFunc("POST /prototype/viewer", protected(func(w http.ResponseWriter, r *http.Request) {
		if !mutation(w, r) {
			return
		}
		var b struct {
			ID      string
			Visible bool
		}
		if !decode(w, r, &b) {
			return
		}
		if !validID.MatchString(b.ID) {
			http.Error(w, "Invalid viewer", 400)
			return
		}
		g.mu.Lock()
		defer g.mu.Unlock()
		if _, ok := g.viewers[b.ID]; !ok && len(g.viewers) >= 32 {
			http.Error(w, "Viewer limit reached", 429)
			return
		}
		g.viewers[b.ID] = lease{Seen: time.Now(), Active: b.Visible}
		if err := g.transition(time.Now()); err != nil {
			http.Error(w, "Browser unavailable", 503)
			return
		}
		reply(w, map[string]string{"state": g.state})
	}))
	mux.HandleFunc("POST /prototype/agent", protected(func(w http.ResponseWriter, r *http.Request) {
		if !mutation(w, r) {
			return
		}
		var b struct {
			ID     string
			Active bool
		}
		if !decode(w, r, &b) {
			return
		}
		if !validID.MatchString(b.ID) {
			http.Error(w, "Invalid agent lease", 400)
			return
		}
		g.mu.Lock()
		defer g.mu.Unlock()
		if b.Active {
			if len(g.agents) >= 16 {
				http.Error(w, "Agent limit reached", 429)
				return
			}
			g.agents[b.ID] = time.Now()
		} else {
			delete(g.agents, b.ID)
		}
		if err := g.transition(time.Now()); err != nil {
			http.Error(w, "Browser unavailable", 503)
			return
		}
		reply(w, map[string]string{"state": g.state})
	}))
	mux.HandleFunc("POST /prototype/command", protected(func(w http.ResponseWriter, r *http.Request) {
		if !mutation(w, r) {
			return
		}
		var b struct {
			AgentID string
			Method  string
			Params  json.RawMessage
		}
		if !decode(w, r, &b) {
			return
		}
		switch b.Method {
		case "Runtime.evaluate", "Page.navigate", "Page.reload", "Page.getNavigationHistory", "Page.navigateToHistoryEntry":
		default:
			http.Error(w, "Unsupported command", 400)
			return
		}
		g.mu.Lock()
		defer g.mu.Unlock()
		g.activity(time.Now())
		if _, ok := g.agents[b.AgentID]; !ok {
			http.Error(w, "Acquire an agent lease", 409)
			return
		}
		g.agents[b.AgentID] = time.Now()
		if err := g.transition(time.Now()); err != nil {
			http.Error(w, "Browser unavailable", 503)
			return
		}
		result, err := g.call(b.Method, b.Params)
		if err != nil {
			http.Error(w, err.Error(), 502)
			return
		}
		reply(w, json.RawMessage(result))
	}))
	// Browser toolbar operations hold a short activity lease for their duration.
	mux.HandleFunc("POST /prototype/navigate", protected(func(w http.ResponseWriter, r *http.Request) {
		if !mutation(w, r) {
			return
		}
		var b struct {
			URL    string
			Action string
		}
		if !decode(w, r, &b) {
			return
		}
		g.mu.Lock()
		defer g.mu.Unlock()
		g.agents["toolbar"] = time.Now()
		defer delete(g.agents, "toolbar")
		if err := g.transition(time.Now()); err != nil {
			http.Error(w, "Browser unavailable", 503)
			return
		}
		var result json.RawMessage
		var err error
		switch b.Action {
		case "navigate":
			u, e := url.Parse(b.URL)
			if e != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil {
				http.Error(w, "Enter an HTTP or HTTPS URL", 400)
				return
			}
			result, err = g.call("Page.navigate", map[string]any{"url": b.URL})
		case "reload":
			result, err = g.call("Page.reload", map[string]any{})
		case "back", "forward":
			var data json.RawMessage
			data, err = g.call("Page.getNavigationHistory", map[string]any{})
			if err == nil {
				var h struct {
					CurrentIndex int
					Entries      []struct{ ID int }
				}
				err = json.Unmarshal(data, &h)
				i := h.CurrentIndex - 1
				if b.Action == "forward" {
					i = h.CurrentIndex + 1
				}
				if err == nil && i >= 0 && i < len(h.Entries) {
					result, err = g.call("Page.navigateToHistoryEntry", map[string]any{"entryId": h.Entries[i].ID})
				}
			}
		default:
			http.Error(w, "Unknown action", 400)
			return
		}
		if err != nil {
			http.Error(w, err.Error(), 502)
			return
		}
		if len(result) == 0 {
			result = json.RawMessage(`{}`)
		}
		reply(w, result)
	}))
	upstream, _ := url.Parse("http://127.0.0.1:8080")
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	mux.Handle("/api/", protected(func(w http.ResponseWriter, r *http.Request) { proxy.ServeHTTP(w, r) }))
	// Only viewer assets and license notices are public; Neko's full UI is not served.
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		paths := map[string]string{"/": "index.html", "/client.js": "client.js", "/style.css": "style.css", "/THIRD_PARTY_NOTICES.txt": "THIRD_PARTY_NOTICES.txt"}
		file, ok := paths[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, "/prototype/public/"+file)
	})
	server := http.Server{Addr: ":18880", Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/prototype/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		mux.ServeHTTP(w, r)
	}), ReadHeaderTimeout: 5 * time.Second}
	fmt.Println("Prototype viewer listening on :18880")
	log.Fatal(server.ListenAndServe())
}
