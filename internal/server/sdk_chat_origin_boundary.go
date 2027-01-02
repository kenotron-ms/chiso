package server

import (
	"net/http"
	"strings"
)

// SDK-owned MCP processes attach the chat capability to every local request.
// A live chat can address peer chats subject to Work parent admission policy. Browser and external local clients keep their existing
// authentication path. Goal mutations have separate controls.
func (s *Server) sdkChatOriginBoundary(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Standalone same-user MCP clients may file feedback or explicitly
		// address a selected browser without a Chat. These require the local token.
		browserExternal := r.URL.Path == "/api/sdk-browser" || r.URL.Path == "/api/sdk-browser/desktop" || strings.HasPrefix(r.URL.Path, "/api/sdk-browser/desktop/")
		if browserExternal && r.Header.Get("X-Chiso-Origin") == "" && r.Header.Get("X-Chiso-Remote-Chat") == "" && s.agentChatRequest(r) {
			next.ServeHTTP(w, r)
			return
		}
		if (r.URL.Path == "/api/feedback/github" || r.URL.Path == "/api/browser-diagnostics" || r.URL.Path == "/api/work-bubbles") && r.Header.Get("X-Chiso-Origin") == "" && s.agentChatRequest(r) {
			next.ServeHTTP(w, r)
			return
		}
		if s.remoteAgentChatRequest(r) || s.localContinuationMCPRequest(r) || (r.Header.Get("X-Chiso-Origin") == "" && r.Header.Get("X-Chiso-Remote-Chat") == "" && strings.HasPrefix(r.URL.Path, "/api/sdk-chats/") && (strings.HasSuffix(r.URL.Path, "/branch") || strings.HasSuffix(r.URL.Path, "/rename")) && s.agentChatRequest(r)) {
			next.ServeHTTP(w, r)
			return
		}
		token := r.Header.Get("X-Chiso-Origin")
		if token == "" && r.Header.Get("X-Chiso-Agent") != "1" {
			next.ServeHTTP(w, r)
			return
		}
		if token == "" {
			http.Error(w, "chat capability required", http.StatusForbidden)
			return
		}

		h := s.sdkChats
		h.mu.Lock()
		senderID := h.originTokenChats[token]
		sender := h.chats[senderID]
		allowed := sender != nil && !sender.Archived && h.originTokens[senderID] == token
		path := strings.TrimPrefix(r.URL.Path, "/api/sdk-chats/")
		if allowed && path != r.URL.Path && path != "search-content" && !(r.Method == http.MethodPost && strings.HasSuffix(path, "/archive")) {
			targetID := strings.SplitN(path, "/", 2)[0]
			if targetID == "self" {
				targetID = senderID
				if strings.HasSuffix(r.URL.Path, "/rename") {
					r.SetPathValue("id", senderID)
				}
			}
			_, allowed = h.authorizedChatSenderLocked(token, targetID)

		}
		h.mu.Unlock()
		if !allowed {
			http.Error(w, "chat capability does not authorize this request", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}
