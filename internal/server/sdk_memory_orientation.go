package server

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"
)

type memoryOrientation struct {
	Revision string `json:"revision"`
	Text     string `json:"text"`
}

// A foreground turn only reads committed indexes. It never joins a learner
// future or invokes a model. The total reference budget is 16 KiB.
func (h *sdkChatHost) memoryOrientation(id string) memoryOrientation {
	h.mu.Lock()
	chat := h.chats[id]
	if chat == nil {
		h.mu.Unlock()
		return memoryOrientation{}
	}
	ids, project := h.librarySourcesLocked(chat), chat.WorkspaceID
	if h.projects[project] == nil {
		project = ""
	}
	h.mu.Unlock()
	var indexes []map[string]any
	var identity []map[string]string
	remaining := 16 << 10
	for _, candidate := range h.memoryCandidates(ids, project) {
		if remaining == 0 || len(indexes) == 16 {
			break
		}
		selected, revision, err := candidate.store.ReadIndexes(candidate.scope, candidate.id, 0, 16-len(indexes), remaining)
		if err != nil {
			continue
		}
		for _, index := range selected {
			remaining -= len(index.Text)
			params := url.Values{"revision": {strconv.FormatUint(revision, 10)}, "page": {index.Path}}
			identity = append(identity, map[string]string{"source": candidate.citation, "name": candidate.title(""), "path": index.Path, "text": index.Text, "truncated": strconv.FormatBool(index.Truncated)})
			indexes = append(indexes, map[string]any{"source": candidate.citation, "name": candidate.title(""), "revision": revision, "path": index.Path, "text": index.Text, "truncated": index.Truncated, "citation": candidate.citation + "?" + params.Encode()})
		}
	}
	encoded, _ := json.Marshal(indexes)
	fingerprint, _ := json.Marshal(identity)
	return memoryOrientation{Revision: fmt.Sprintf("%x", sha256.Sum256(fingerprint)), Text: string(encoded)}
}

// Reads require a current chat capability and re-resolve selection, so an old
// citation cannot bypass an opt-out or cross a project/source boundary.
func (s *Server) handleSDKLibraryRead(w http.ResponseWriter, r *http.Request) {
	h := s.sdkChats
	h.mu.Lock()
	token := r.Header.Get("X-Chiso-Origin")
	chat := h.chats[h.originTokenChats[token]]
	if token == "" || chat == nil || chat.Archived || h.originTokens[chat.ID] != token {
		h.mu.Unlock()
		http.Error(w, "a current chat capability is required", 403)
		return
	}
	ids, project := h.librarySourcesLocked(chat), chat.WorkspaceID
	if h.projects[project] == nil {
		project = ""
	}
	h.mu.Unlock()
	citation, err := url.Parse(r.URL.Query().Get("citation"))
	if err != nil || citation.IsAbs() || citation.Host != "" || citation.Fragment != "" {
		http.Error(w, "invalid library citation", 400)
		return
	}
	requested, err := strconv.ParseUint(citation.Query().Get("revision"), 10, 64)
	if err != nil || requested == 0 {
		http.Error(w, "a pinned revision is required", 400)
		return
	}
	for _, candidate := range h.memoryCandidates(ids, project) {
		if candidate.citation != citation.Path {
			continue
		}
		bundle, revision, err := candidate.store.Read(candidate.scope, candidate.id, requested)
		if err != nil {
			break
		}
		page := citation.Query().Get("page")
		var text string
		found := false
		_ = bundle.WriteFiles(func(name string, content []byte) error {
			if name == page && strings.HasSuffix(name, ".md") {
				found = true
				text = string(content)
			}
			return nil
		})
		if !found {
			break
		}
		offset := 0
		if raw := r.URL.Query().Get("offset"); raw != "" {
			parsed, err := strconv.Atoi(raw)
			if err != nil || parsed < 0 || parsed > len(text) {
				http.Error(w, "invalid page offset", 400)
				return
			}
			offset = parsed
		}
		for offset < len(text) && !utf8.RuneStart(text[offset]) {
			offset++
		}
		text = text[offset:]
		const limit = 24 << 10
		truncated := len(text) > limit
		if truncated {
			text = text[:limit]
			for !utf8.ValidString(text) {
				text = text[:len(text)-1]
			}
		}
		h.appendEvent(sdkEvent{SessionID: chat.ID, Type: "memory.read", Text: citation.String()})
		w.Header().Set("Cache-Control", "no-store")
		writeSDKJSON(w, 200, map[string]any{"citation": citation.String(), "revision": revision, "text": text, "truncated": truncated, "offset": offset, "nextOffset": offset + len(text)})
		return
	}
	http.Error(w, "citation is outside the selected library or unavailable", 404)
}
