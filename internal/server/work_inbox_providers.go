package server

import (
	"context"
	"net/http"
	"time"
)

// Saved source identity and scheduling are provider independent. Each adapter
// owns retrieval and the translation of its source identity into canonical Work
// admission. Adding a provider does not give it execution/scheduler authority.
type workInboxProvider interface {
	sync(context.Context, *Server, string)
	admit(http.ResponseWriter, *http.Request, *Server)
}
type gitHubInboxProvider struct{}

func (gitHubInboxProvider) sync(ctx context.Context, s *Server, id string) {
	s.syncGitHubInboxSource(ctx, id)
	s.autoAdmitGitHubInboxSource(ctx, id)
}
func (gitHubInboxProvider) admit(w http.ResponseWriter, r *http.Request, s *Server) {
	s.handleGitHubInboxItem(w, r)
}

var workInboxProviders = map[string]workInboxProvider{"github": gitHubInboxProvider{}}

func (s *Server) syncInboxSource(ctx context.Context, id string) {
	b := s.workInbox
	b.mu.Lock()
	source := b.Sources[id]
	if source == nil {
		b.mu.Unlock()
		return
	}
	provider := workInboxProviders[source.Provider]
	if provider == nil {
		source.Error = "This Inbox provider is unavailable; the saved source is retained"
		source.NextSync = time.Now().Add(5 * time.Minute)
		_ = b.saveLocked()
	}
	b.mu.Unlock()
	if provider != nil {
		provider.sync(ctx, s, id)
	}
}
func (s *Server) handleWorkInboxItem(w http.ResponseWriter, r *http.Request) {
	b := s.workInbox
	b.mu.Lock()
	source := b.Sources[r.PathValue("id")]
	var provider workInboxProvider
	if source != nil {
		provider = workInboxProviders[source.Provider]
	}
	b.mu.Unlock()
	if source == nil {
		http.NotFound(w, r)
		return
	}
	if provider == nil {
		http.Error(w, "This Inbox provider is unavailable; saved data is retained", 503)
		return
	}
	provider.admit(w, r, s)
}
