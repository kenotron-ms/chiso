package server

import (
	"net/http"
	"time"
)

// Stored alongside source state so reconnect/reload can replay stable event IDs.
// Consumers deduplicate by ID. Short reads avoid exhausting HTTP/1.1 browser
// connection pools when several tabs already hold chat/name event streams.
type workInboxEvent struct {
	ID          string    `json:"id"`
	Kind        string    `json:"kind"`
	SourceID    string    `json:"sourceId"`
	ProjectID   string    `json:"projectId"`
	Message     string    `json:"message"`
	Severity    string    `json:"severity"`
	IncidentID  string    `json:"incidentId,omitempty"`
	SourceName  string    `json:"sourceName,omitempty"`
	ProjectName string    `json:"projectName,omitempty"`
	LastAttempt time.Time `json:"lastAttempt,omitempty"`
	NextSync    time.Time `json:"nextSync,omitempty"`
	Failures    int       `json:"failures,omitempty"`
	Resolved    bool      `json:"resolved,omitempty"`
	Count       int       `json:"count,omitempty"`
	At          time.Time `json:"at"`
}

func (b *workInbox) eventLocked(event workInboxEvent) {
	if source := b.Sources[event.SourceID]; source != nil {
		if event.IncidentID == "" && (event.Kind == "inbox.error" || event.Resolved) {
			event.IncidentID = source.ErrorIncident
		}
		event.SourceName = source.Repository
		event.LastAttempt = source.LastAttempt
		event.NextSync = source.NextSync
		event.Failures = source.Failures
	}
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
	h := s.sdkChats
	h.mu.Lock()
	names := map[string]string{}
	for id, project := range h.projects {
		names[id] = project.Name
	}
	h.mu.Unlock()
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
	events := append([]workInboxEvent{}, b.Events[start:]...)
	for i := range events {
		if name := names[events[i].ProjectID]; name != "" {
			events[i].ProjectName = name
		}
		if source := b.Sources[events[i].SourceID]; source != nil {
			events[i].SourceName = source.Repository
			if events[i].Kind == "inbox.error" && (source.Error == "" || source.ErrorIncident != events[i].IncidentID) {
				events[i].Resolved = true
			}
		}
	}
	origins := []map[string]string{}
	for _, source := range b.Sources {
		origins = append(origins, map[string]string{"id": source.ID, "name": source.Repository, "projectId": source.ProjectID, "projectName": names[source.ProjectID]})
	}
	writeSDKJSON(w, 200, map[string]any{"events": events, "origins": origins})
}
