package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
)

// Response views do not alter durable Work or its private recovery journal.
// Apply the same private-operation authority to every shared Work response,
// including lists, mutation responses, graph nodes and update history.
func (s *Server) workResponsePrivacy(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/sdk-work" && !strings.HasPrefix(r.URL.Path, "/api/sdk-work/") {
			next.ServeHTTP(w, r)
			return
		}
		h := s.sdkChats
		h.mu.Lock()
		actor := h.requestWorkActorLocked(r)
		h.mu.Unlock()
		next.ServeHTTP(&sdkWorkJSONWriter{ResponseWriter: w, actor: actor}, r)
	})
}

type sdkWorkJSONWriter struct {
	http.ResponseWriter
	actor sdkWorkActor
}

func (w *sdkWorkJSONWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *sdkWorkJSONWriter) sdkJSONView(value any) (any, error) {
	if w.actor.Kind == "human" || w.actor.Kind == "external-tool" {
		return value, nil
	}
	body, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var view any
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if err := decoder.Decode(&view); err != nil {
		return nil, err
	}
	var redact func(any, bool)
	redact = func(node any, private bool) {
		switch node := node.(type) {
		case map[string]any:
			// Work updates have an event ID and optional former owner, but no
			// createdAt. They inherit the current Work's authority, never the
			// historical owner named by an assignment update.
			_, hasID := node["id"].(string)
			_, hasCreatedAt := node["createdAt"].(string)
			if owner, isWork := node["ownerSessionId"].(string); isWork && hasID && hasCreatedAt {
				private = w.actor.Kind == "chat" && owner != "" && owner == w.actor.SessionID
			}
			if !private {
				delete(node, "resolveRun")
			}
			for _, child := range node {
				redact(child, private)
			}
		case []any:
			for _, child := range node {
				redact(child, private)
			}
		}
	}
	redact(view, false)
	return view, nil
}
