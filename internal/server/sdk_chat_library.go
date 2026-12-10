package server

import (
	"encoding/json"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

const ownProjectMemory = "project-memory"

func (h *sdkChatHost) installedMemory() projectmemory.Store {
	return projectmemory.NewStore(filepath.Join(h.dir, "memory-library"))
}

// librarySourcesLocked resolves the current selection. An explicit empty slice
// opts out of project defaults.
func (h *sdkChatHost) librarySourcesLocked(chat *sdkChat) []string {
	if chat.LibrarySources != nil {
		return slices.Clone(*chat.LibrarySources)
	}
	if project := h.projects[chat.WorkspaceID]; project != nil {
		if project.LibraryDefaults != nil {
			return slices.Clone(*project.LibraryDefaults)
		}
		return []string{ownProjectMemory}
	}
	return nil
}

func (h *sdkChatHost) validateLibrarySourcesLocked(ids []string, hasProject bool) (bool, error) {
	heads, err := h.installedMemory().Heads("installed")
	if err != nil {
		return false, err
	}
	seen := make(map[string]bool)
	for _, id := range ids {
		valid := heads[id] != 0 && !projectmemory.ReservedBundle(id) && !projectmemory.InternalBundle(id)
		if id == ownProjectMemory {
			valid = hasProject
		}
		if !valid || seen[id] {
			return false, nil
		}
		seen[id] = true
	}
	return true, nil
}

func (s *Server) handleSDKChatLibrary(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "library settings require a human browser", http.StatusForbidden)
		return
	}
	var request struct {
		Sources *[]string `json:"sources"`
	}
	if r.Method == http.MethodPut {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&request); err != nil {
			http.Error(w, "invalid library selection", http.StatusBadRequest)
			return
		}
	}
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	chat := h.chats[r.PathValue("id")]
	if chat == nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodPut {
		if request.Sources != nil {
			valid, err := h.validateLibrarySourcesLocked(*request.Sources, h.projects[chat.WorkspaceID] != nil)
			if err != nil {
				http.Error(w, "library could not be read", http.StatusInternalServerError)
				return
			}
			if !valid {
				http.Error(w, "invalid library source", http.StatusBadRequest)
				return
			}
		}
		updated := *chat
		updated.LibrarySources = request.Sources
		if err := h.saveLocked(&updated); err != nil {
			http.Error(w, "library selection could not be saved", http.StatusInternalServerError)
			return
		}
		chat.LibrarySources = updated.LibrarySources
	}
	writeSDKJSON(w, http.StatusOK, map[string]any{
		"sources":     append([]string{}, h.librarySourcesLocked(chat)...),
		"useDefaults": chat.LibrarySources == nil,
		"hasProject":  h.projects[chat.WorkspaceID] != nil,
	})
}

type sdkMemoryMatch struct {
	Source   string `json:"source"`
	Title    string `json:"title"`
	Excerpt  string `json:"excerpt"`
	Citation string `json:"citation"`
	score    int
}

func (s *Server) handleSDKLibrarySearch(w http.ResponseWriter, r *http.Request) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" || len(query) > 512 {
		http.Error(w, "query must contain 1 to 512 bytes", http.StatusBadRequest)
		return
	}
	h := s.sdkChats
	h.mu.Lock()
	token := r.Header.Get("X-Chiso-Origin")
	chat := h.chats[h.originTokenChats[token]]
	if token == "" || chat == nil || chat.Archived || h.originTokens[chat.ID] != token {
		h.mu.Unlock()
		http.Error(w, "a current chat capability is required", http.StatusForbidden)
		return
	}
	ids := h.librarySourcesLocked(chat)
	project := chat.WorkspaceID
	if h.projects[project] == nil {
		project = ""
	}
	h.mu.Unlock()

	candidates := h.memoryCandidates(ids, project)
	terms := strings.Fields(strings.ToLower(query))
	matches := make([]sdkMemoryMatch, 0, 5)
	for _, candidate := range candidates {
		if r.Context().Err() != nil {
			return
		}
		bundle, revision, err := candidate.store.Read(candidate.scope, candidate.id, 0)
		if err != nil {
			continue
		}
		sourceName := candidate.title(bundle.Index().Title)
		_ = bundle.WriteFiles(func(name string, content []byte) error {
			page, ok := bundle.Page(name)
			if !ok {
				return nil
			}
			title := page.Title
			if title == "" {
				title = name
			}
			text := strings.ToLower(string(content))
			score := 0
			for _, term := range terms {
				if strings.Contains(strings.ToLower(sourceName), term) {
					score++
				}
				if strings.Contains(text, term) {
					score++
				}
				if strings.Contains(strings.ToLower(title), term) {
					score += 2
				}
			}
			if score == 0 || (len(matches) == cap(matches) && score <= matches[len(matches)-1].score) {
				return nil
			}
			excerpt := []rune(string(content))
			excerpt = excerpt[:min(len(excerpt), 3000)]
			params := url.Values{"revision": {strconv.FormatUint(revision, 10)}, "page": {name}}
			if len(matches) == cap(matches) {
				matches = matches[:len(matches)-1]
			}
			matches = append(matches, sdkMemoryMatch{
				Source: sourceName, Title: title, Excerpt: string(excerpt),
				Citation: candidate.citation + "?" + params.Encode(), score: score,
			})
			slices.SortStableFunc(matches, func(a, b sdkMemoryMatch) int { return b.score - a.score })
			return nil
		})
	}
	citations := make([]string, 0, len(matches))
	for _, match := range matches {
		citations = append(citations, match.Citation)
	}
	receipt, _ := json.Marshal(citations)
	h.appendEvent(sdkEvent{SessionID: chat.ID, Type: "memory.search", Raw: receipt})
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, http.StatusOK, matches)
}

type memoryCandidate struct {
	store               projectmemory.Store
	scope, id, citation string
}

func (candidate memoryCandidate) title(fallback string) string {
	row, err := candidate.store.Connection(candidate.scope, candidate.id)
	if err == nil && row != nil && row.Name != "" {
		return row.Name
	}
	return fallback
}

func (h *sdkChatHost) memoryCandidates(ids []string, project string) []memoryCandidate {
	var candidates []memoryCandidate
	for _, id := range ids {
		if projectmemory.ReservedBundle(id) || projectmemory.InternalBundle(id) {
			continue
		}
		if id != ownProjectMemory {
			candidates = append(candidates, memoryCandidate{h.installedMemory(), "installed", id, "/api/sdk-memory/" + id})
		} else if project != "" {
			store := h.memoryStore()
			heads, err := store.Heads(project)
			if err != nil {
				return nil
			}
			keys := make([]string, 0, len(heads))
			for key := range heads {
				if !projectmemory.ReservedBundle(key) {
					keys = append(keys, key)
				}
			}
			slices.Sort(keys)
			for _, key := range keys {
				candidates = append(candidates, memoryCandidate{store, project, key, "/api/sdk-projects/" + project + "/memory/" + key})
			}
		}
	}
	return candidates
}
