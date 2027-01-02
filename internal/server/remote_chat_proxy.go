package server

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/browserhost"
	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/termuxbridge"
	"github.com/kenotron-ms/chiso/internal/transport"
)

type remoteChatDialer interface {
	DialChat(context.Context, transport.HostRef) (net.Conn, error)
}

// handleRemoteChatProxy forwards only chat API calls over the selected SSH
// machine. Terminal WebSockets and all other app routes stay on this server.
func (s *Server) handleRemoteChatProxy(w http.ResponseWriter, r *http.Request) {
	agentRequest := s.agentRemoteChatRequest(r)
	if !humanBrowserRequest(r) && !agentRequest {
		http.Error(w, "remote chat requires a browser or scoped agent request", http.StatusForbidden)
		return
	}
	hostID := r.PathValue("id")
	rest := strings.TrimPrefix(r.URL.Path, "/api/remote-chat/"+hostID)
	if s.termux != nil && hostID == termuxHostID && (strings.HasPrefix(rest, "/api/sdk-") || rest == "/api/config" || strings.HasPrefix(rest, "/api/ai/")) {
		// Retain existing Termux chat links after making it the default workspace.
		request := r.Clone(r.Context())
		url := *r.URL
		request.URL = &url
		request.URL.Path, request.URL.RawPath = rest, ""
		s.serveNativeWorkspace(w, request)
		return
	}
	libraryRead := r.Method == http.MethodGet && (rest == "/api/ai/library" || rest == "/api/ai/library/events") && humanBrowserRequest(r)
	providerSetup := humanBrowserRequest(r) && (rest == "/api/ai/providers" || strings.HasPrefix(rest, "/api/ai/providers/") || rest == "/api/config" || rest == "/api/ai/library/crush/refresh")
	resolveReadiness := r.Method == http.MethodGet && rest == "/api/resolve/readiness"
	if !strings.HasPrefix(rest, "/api/sdk-") && rest != "/api/chat-ui/navigate" && rest != "/api/notifications" && !libraryRead && !resolveReadiness && !providerSetup {
		http.NotFound(w, r)
		return
	}
	registry := s.hub.Remotes()
	// SSH discovery is not consent to keep using a machine. Chat traffic must
	// obey the same explicit connection boundary as terminal traffic.
	state, _, _ := registry.Observed(hostID)
	if state != HostConnected {
		http.Error(w, "remote host is not connected", http.StatusConflict)
		return
	}
	host, ok := registry.Get(hostID)
	if !ok {
		http.Error(w, "remote host is not connected", http.StatusConflict)
		return
	}
	dialer, ok := registry.Transport().(remoteChatDialer)
	if !ok {
		http.Error(w, "remote chat transport unavailable", http.StatusServiceUnavailable)
		return
	}
	headerTimeout := 30 * time.Second
	discovery := r.Method == http.MethodGet && (rest == "/api/sdk-chat-catalog" || strings.HasPrefix(rest, "/api/sdk-chats/") && strings.HasSuffix(rest, "/settings"))
	// Let the backend's bounded read return its application receipt before the
	// SSH proxy times out. These GETs never inherit mutation-length budgets.
	if discovery {
		headerTimeout = 50 * time.Second
	}
	if strings.HasPrefix(rest, "/api/sdk-chat-purges/") {
		headerTimeout = 60 * time.Second
	}
	chatID, isChatPath := strings.CutPrefix(rest, "/api/sdk-chats/")
	directChatPath := isChatPath && chatID != "" && !strings.Contains(chatID, "/")
	if r.Method == http.MethodPost && strings.HasSuffix(rest, "/continue") {
		headerTimeout = 95 * time.Second
	}
	if r.Method == http.MethodPost && (rest == "/api/sdk-chats" || directChatPath || strings.HasSuffix(rest, "/control-send") || (strings.HasSuffix(rest, "/branch") || strings.HasSuffix(rest, "/rename"))) {
		headerTimeout = 4 * time.Minute
	}
	transport := &http.Transport{Proxy: nil, DisableKeepAlives: true, DisableCompression: true,
		ResponseHeaderTimeout: headerTimeout,
		DialContext:           func(ctx context.Context, _, _ string) (net.Conn, error) { return dialer.DialChat(ctx, host) },
	}
	defer transport.CloseIdleConnections()
	out := r.Clone(r.Context())
	out.URL.Scheme = "http"
	out.URL.Host = "localhost"
	out.URL.Path = rest
	out.URL.RawPath = ""
	out.Host = "localhost"
	out.RequestURI = ""
	out.Header = r.Header.Clone()
	out.Header.Del("Cookie")
	out.Header.Del("Authorization")
	out.Header.Del("X-Chiso-Remote-Origin-Chat")
	out.Header.Del("X-Chiso-Remote-Origin-Scope")
	out.Header.Del("X-Chiso-Work-Parent-Chats")
	if agentRequest {
		// The local capability is only valid here. Resolve it before the SSH
		// hop and overwrite any caller-supplied remote identity.
		s.sdkChats.mu.Lock()
		senderID := s.sdkChats.originTokenChats[r.Header.Get("X-Chiso-Origin")]
		parents := s.sdkChats.workParentChatsLocked(senderID)
		scope, scopeErr := s.sdkChats.accountScope()
		s.sdkChats.mu.Unlock()
		if senderID == "" || scopeErr != nil {
			http.Error(w, "valid sending chat capability and account namespace required", http.StatusForbidden)
			return
		}
		parentData, _ := json.Marshal(parents)
		out.Header.Set("X-Chiso-Work-Parent-Chats", string(parentData))
		out.Header.Set("X-Chiso-Remote-Origin-Chat", senderID)
		out.Header.Set("X-Chiso-Remote-Origin-Scope", scope)
		out.Header.Del("X-Chiso-Origin")
		inputRoute := r.Method == http.MethodPost && isChatPath && (directChatPath || strings.HasSuffix(rest, "/control-send") || (strings.HasSuffix(rest, "/branch") || strings.HasSuffix(rest, "/rename")))
		if inputRoute && len(parents) > 0 {
			// Resolve the actual SSH account's namespace before comparing IDs.
			// An older peer has no scope endpoint: a possible parent stays
			// conservatively blocked, rather than guessing a destination.
			peerScope := remoteChatAccountScope(r.Context(), transport, out)
			target := strings.SplitN(strings.TrimPrefix(rest, "/api/sdk-chats/"), "/", 2)[0]
			s.sdkChats.mu.Lock()
			rejected := s.sdkChats.workParentTargetLocked(target, parents, peerScope)
			s.sdkChats.mu.Unlock()
			if rejected {
				rejectWorkParentDelivery(w)
				return
			}
		}
	}
	if rest == "/api/sdk-browser" || strings.HasPrefix(rest, "/api/sdk-browser/") {
		if !browserhost.SameOrigin(r) {
			http.Error(w, "Browser access unavailable", 403)
			return
		}
		// The gateway validates the browser origin; the SSH bridge uses its
		// own local authority and backend Host, for HTTP and WebSockets alike.
		out.Header.Del("Origin")
	}
	identity.ExpandHeaders(out.Header)
	if strings.HasPrefix(rest, "/api/sdk-browser/") && strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		proxy := httputil.ReverseProxy{Transport: transport, Director: func(request *http.Request) {
			request.URL = out.URL
			request.Host = out.Host
			request.Header = out.Header.Clone()
		}, ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "Remote browser unavailable", 502)
		}}
		proxy.ServeHTTP(w, r)
		return
	}
	started := time.Now()
	response, err := transport.RoundTrip(out)
	if err != nil {
		if errors.Is(err, termuxbridge.ErrNotReady) {
			w.Header().Set("X-Chiso-Input-Outcome", "not-sent")
		}
		if discovery {
			receipt := sdkID()
			operation := "settings"
			if rest == "/api/sdk-chat-catalog" {
				operation = "catalog"
			}
			kind := sdkReadFailureKind(err)
			log.Printf("sdk_read_proxy_failure receipt=%s machine=%q operation=%s elapsed_ms=%d timeout_ms=%d kind=%s", receipt, hostID, operation, time.Since(started).Milliseconds(), headerTimeout.Milliseconds(), kind)
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Chiso-Error-Origin", "proxy")
			w.Header().Set("X-Chiso-Error-Code", kind)
			w.Header().Set("X-Chiso-Read-ID", receipt)
			http.Error(w, "Could not reach this machine's chat runtime. Retry after checking its connection. Reference: "+receipt+" (proxy).", http.StatusBadGateway)
			return
		}
		http.Error(w, "remote chat backend: "+err.Error(), http.StatusBadGateway)
		return
	}
	defer response.Body.Close()
	if discovery && response.StatusCode >= 500 && response.Header.Get("X-Chiso-Error-Origin") == "proxy" {
		log.Printf("sdk_read_forwarded_proxy_failure receipt=%q machine=%q elapsed_ms=%d code=%q", response.Header.Get("X-Chiso-Read-ID"), hostID, time.Since(started).Milliseconds(), response.Header.Get("X-Chiso-Error-Code"))
	}
	identity.ExpandHeaders(response.Header)
	for key, values := range response.Header {
		if strings.EqualFold(key, "Set-Cookie") || strings.EqualFold(key, "Connection") || strings.EqualFold(key, "Transfer-Encoding") {
			continue
		}
		for _, value := range values {
			w.Header().Add(key, value)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(response.StatusCode)
	flusher, canFlush := w.(http.Flusher)
	if strings.HasPrefix(response.Header.Get("Content-Type"), "text/event-stream") && canFlush {
		buf := make([]byte, 4096)
		for {
			n, readErr := response.Body.Read(buf)
			if n > 0 {
				if _, err = w.Write(buf[:n]); err != nil {
					return
				}
				flusher.Flush()
			}
			if readErr != nil {
				return
			}
		}
	}
	_, _ = io.Copy(w, response.Body)
}

// Read-only identity discovery uses the same authenticated SSH transport as
// the eventual send. No cache can carry one account's identity across reconnect.
func remoteChatAccountScope(ctx context.Context, transport http.RoundTripper, request *http.Request) string {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	probe := request.Clone(ctx)
	probe.Method = http.MethodGet
	probe.Body = nil
	probe.GetBody = nil
	probe.ContentLength = 0
	probe.URL.Path = "/api/sdk-chat-scope"
	probe.URL.RawPath = ""
	probe.URL.RawQuery = ""
	response, err := transport.RoundTrip(probe)
	if err != nil {
		return ""
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return ""
	}
	var result struct {
		Scope string `json:"scope"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&result) != nil {
		return ""
	}
	decoded, err := hex.DecodeString(result.Scope)
	if err != nil || len(decoded) != 32 {
		return ""
	}
	return result.Scope
}
