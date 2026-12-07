package server

import (
	"net/http"
	"time"
)

// Stored alongside source state so reconnect/reload can replay stable event IDs.
// Consumers deduplicate by ID. Short reads avoid exhausting HTTP/1.1 browser
// connection pools when several tabs already hold chat/name event streams.
type workInboxEvent struct {
	ID         string    `json:"id"`
	Kind       string    `json:"kind"`
	SourceID   string    `json:"sourceId"`
	ProjectID  string    `json:"projectId"`
	Message    string    `json:"message"`
	Severity   string    `json:"severity"`
	Count      int       `json:"count,omitempty"`
	IncidentID string    `json:"incidentId,omitempty"`
	Revision   int       `json:"revision,omitempty"`
	Resolved   bool      `json:"resolved,omitempty"`
	At         time.Time `json:"at"`
}

func (b *workInbox) eventLocked(event workInboxEvent) {
	event.ID = sdkID()
	event.At = time.Now().UTC()
	b.Events = append(b.Events, event)
	if len(b.Events) > 200 {
		b.Events = b.Events[len(b.Events)-200:]
	}
}
func (s *Server) handleWorkInboxEvents(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	cursor := r.URL.Query().Get("after")
	b := s.workInbox
	b.mu.Lock()
	defer b.mu.Unlock()
	start := 0
	for i, event := range b.Events {
		if event.ID == cursor {
			start = i + 1
			break
		}
	}
	writeSDKJSON(w, 200, map[string]any{"events": append([]workInboxEvent{}, b.Events[start:]...)})
}
