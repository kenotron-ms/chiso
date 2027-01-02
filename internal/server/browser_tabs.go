package server

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/browserhost"
	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/localipc"
)

func nativeBrowserSocket() string {
	if p := identity.Getenv("CHISO_BROWSER_CONTROL_SOCKET"); p != "" {
		return p
	}
	if runtime.GOOS != "darwin" {
		return ""
	}
	dir, e := os.UserConfigDir()
	if e != nil {
		return ""
	}
	dirs := []string{dir}
	dev := identity.Getenv("CHISO_DEV_INSTANCE") == "1"
	if !dev {
		if home, e := os.UserHomeDir(); e == nil {
			dirs = append(dirs, filepath.Join(home, "Library", "Application Support"))
		}
	}
	for _, base := range dirs {
		for _, name := range []string{"chiso-desktop", "muxterm-desktop"} {
			p := filepath.Join(base, name, "browser-control.sock")
			if info, e := os.Stat(p); e == nil && info.Mode()&os.ModeSocket != 0 {
				return p
			}
		}
	}
	if !dev && identity.Getenv("CHISO_NATIVE_BROWSER") == "1" {
		base := dirs[len(dirs)-1]
		for _, name := range []string{"chiso-desktop", "muxterm-desktop"} {
			if info, e := os.Stat(filepath.Join(base, name)); e == nil && info.IsDir() {
				return filepath.Join(base, name, "browser-control.sock")
			}
		}
		return filepath.Join(base, "chiso-desktop", "browser-control.sock")
	}
	return ""
}
func (s *Server) initBrowserHost() {
	host, _ := os.Hostname()
	s.browserHostname = host
	s.browserSocket = nativeBrowserSocket()
	root := filepath.Join(filepath.Dir(s.sdkChats.dir), "browser")
	s.browserChrome = browserhost.NewChromeFactory(filepath.Join(root, "profiles"))
	s.browserTabs = browserhost.New(s.browserChrome.Create, filepath.Join(root, "tabs.json"), host, "chromium", runtime.GOOS)
}
func (s *Server) browserScopeAllowed(r *http.Request, scope string) bool {
	if r.Header.Get("X-Chiso-Agent") != "1" {
		return true
	}
	if s.remoteAgentChatRequest(r) {
		return scope == "chat-"+r.Header.Get("X-Chiso-Remote-Origin-Chat")
	}
	token := r.Header.Get("X-Chiso-Origin")
	if token == "" {
		return scope == "desktop"
	}
	s.sdkChats.mu.Lock()
	id := s.sdkChats.originTokenChats[token]
	s.sdkChats.mu.Unlock()
	return id != "" && scope == "chat-"+id
}
func (s *Server) handleBrowserTabs(w http.ResponseWriter, r *http.Request) {
	if !browserhost.SameOrigin(r) {
		http.Error(w, "Browser access unavailable", 403)
		return
	}
	rest := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/sdk-browser"), "/")
	if rest == "" {
		if r.Method != http.MethodGet {
			w.WriteHeader(405)
			return
		}
		if s.browserSocket != "" {
			s.proxyNativeBrowser(w, r)
			return
		}
		browserhost.WriteJSON(w, map[string]any{"host": s.browserHostname, "hostOS": runtime.GOOS, "backend": "chromium", "available": browserhost.ChromiumExecutable() != ""})
		return
	}
	parts := strings.Split(rest, "/")
	scope := parts[0]
	if !browserhost.ValidScope(scope) || !s.browserScopeAllowed(r, scope) {
		http.Error(w, "Browser tab belongs to another chat", 403)
		return
	}
	if s.browserSocket != "" {
		s.proxyNativeBrowser(w, r)
		return
	}
	if len(parts) == 2 && parts[1] == "action" {
		s.handleBrowserAgentAction(w, r, scope)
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
	s.browserTabs.Serve(w, r, scope, id, op)
}
func (s *Server) handleBrowserAgentAction(w http.ResponseWriter, r *http.Request, scope string) {
	if r.Method != http.MethodPost {
		w.WriteHeader(405)
		return
	}
	var c browserhost.Command
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&c) != nil {
		http.Error(w, "Invalid browser command", 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	value, e := s.browserTabs.Action(ctx, scope, c)
	if e != nil {
		http.Error(w, e.Error(), 409)
		return
	}
	browserhost.WriteJSON(w, value)
}

func (s *Server) proxyNativeBrowser(w http.ResponseWriter, r *http.Request) {
	transport := &http.Transport{Proxy: nil, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return localipc.DialContext(ctx, s.browserSocket)
	}, ResponseHeaderTimeout: 25 * time.Second}
	defer transport.CloseIdleConnections()
	proxy := httputil.ReverseProxy{Transport: transport, Director: func(out *http.Request) {
		out.URL.Scheme = "http"
		out.URL.Host = "unix"
		out.Host = "unix"
		out.Header.Del("Origin")
		out.Header.Del("Cookie")
		out.Header.Del("Authorization")
		out.Header.Del("X-Chiso-Origin")
	}, ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) { http.Error(w, "Open Chiso on this host", 503) }}
	proxy.ServeHTTP(w, r)
}
