package server

import (
	"context"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
)

func (s *Server) browserOrigin(r *http.Request) string {
	if origin := s.publicBaseURL(); origin != "" {
		return origin
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return scheme + "://" + r.Host
}

// handleRemoteBrowserView runs behind the home session middleware. The peer's
// normal viewer handler owns the target, frame credits and control generation.
func (s *Server) handleRemoteBrowserView(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet || !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") ||
		r.Header.Get("Sec-WebSocket-Key") == "" || r.Header.Get("Origin") != s.browserOrigin(r) ||
		r.Header.Get("Authorization") != "" || r.Header.Get("X-Chiso-Agent") != "" || r.Header.Get("X-Chiso-Origin") != "" {
		http.Error(w, "Browser viewer required", http.StatusForbidden)
		return
	}

	// Keep escaped path separators and dot segments out of the rebuilt URL.
	for _, name := range []string{"chat", "host", "tab"} {
		v := r.PathValue(name)
		if strings.Contains(v, "/") || v == "." || v == ".." {
			http.NotFound(w, r)
			return
		}
	}
	registry := s.hub.Remotes()
	host, removed, ok := registry.connectedMembership(r.PathValue("machine"))
	if !ok {
		http.Error(w, "remote host is not connected", http.StatusConflict)
		return
	}
	dialer, ok := registry.Transport().(remoteChatDialer)
	if !ok {
		http.Error(w, "remote chat transport unavailable", http.StatusServiceUnavailable)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	go func() {
		select {
		case <-removed:
			cancel()
		case <-ctx.Done():
		}
	}()

	transport := &http.Transport{
		DisableKeepAlives: true, DisableCompression: true, ResponseHeaderTimeout: 30 * time.Second,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return dialer.DialChat(ctx, host) },
	}
	defer transport.CloseIdleConnections()
	proxy := httputil.ReverseProxy{
		Transport: transport,
		Rewrite: func(p *httputil.ProxyRequest) {
			path := "/api/sdk-chats/" + r.PathValue("chat") + "/browser/" + r.PathValue("host") + "/tabs/" + r.PathValue("tab") + "/view"
			p.Out.URL = &url.URL{Scheme: "http", Host: "localhost", Path: path}
			p.Out.Host = "localhost"
			// Only handshake fields cross SSH. chat-connect authenticates with
			// the peer's own token after the home origin has been checked.
			h := make(http.Header)
			for _, key := range []string{"Connection", "Upgrade", "Sec-WebSocket-Key", "Sec-WebSocket-Version", "Sec-WebSocket-Protocol"} {
				for _, value := range p.Out.Header.Values(key) {
					h.Add(key, value)
				}
			}
			h.Set("Origin", "http://localhost")
			p.Out.Header = h
		},
		ModifyResponse: func(res *http.Response) error {
			res.Header.Del("Set-Cookie")
			return nil
		},
	}
	proxy.ServeHTTP(w, r.WithContext(ctx))
}
