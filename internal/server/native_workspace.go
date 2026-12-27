package server

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httputil"
	"strings"

	"github.com/kenotron-ms/chiso/internal/termuxbridge"
)

// The Android app owns presentation and credentials. Termux owns projects,
// files, conversations and tools; an unavailable workspace has no local fallback.
func (s *Server) nativeWorkspacePath(r *http.Request) bool {
	if s.termux == nil {
		return false
	}
	if r.URL.Path == "/api/sdk-chat-catalog" && r.URL.Query().Get("projectPath") == "" {
		return false // Provider/model setup works before a workspace is installed.
	}
	return strings.HasPrefix(r.URL.Path, "/api/sdk-") || strings.HasPrefix(r.URL.Path, "/api/terminal/") || r.URL.Path=="/api/android/job-triggers"
}

func (s *Server) serveNativeWorkspace(w http.ResponseWriter, r *http.Request) {
	manager := s.termux.manager
	if manager.Status().State != "connected" {
		w.Header().Set("X-Chiso-Input-Outcome", "not-sent")
		http.Error(w, "Set up Termux", http.StatusServiceUnavailable)
		return
	}
	transport := &http.Transport{DisableKeepAlives: true, DisableCompression: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return manager.Dial(ctx, "chat") },
	}
	defer transport.CloseIdleConnections()
	proxy := &httputil.ReverseProxy{
		Director: func(out *http.Request) {
			out.URL.Scheme, out.URL.Host, out.Host = "http", "localhost", "localhost"
			out.Header.Del("Cookie")
			out.Header.Del("Authorization")
			if out.URL.Path == "/api/sdk-chat-catalog" && out.URL.Query().Get("savedDefaults") == "true" {
				s.cfgMu.RLock()
				defaults := s.cfg.AI.HarnessDefaults["crush"]
				s.cfgMu.RUnlock()
				query := out.URL.Query()
				if query.Get("model") == "" && defaults.Model != "" {
					query.Set("model", defaults.Model)
					out.URL.RawQuery = query.Encode()
				}
			}
		},
		Transport:     transport,
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			if errors.Is(err, termuxbridge.ErrNotReady) {
				w.Header().Set("X-Chiso-Input-Outcome", "not-sent")
			}
			http.Error(w, "Termux unavailable", http.StatusBadGateway)
		},
	}
	proxy.ServeHTTP(w, r)
}
