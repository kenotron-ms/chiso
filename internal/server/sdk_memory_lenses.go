package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

// Lens tools operate only on the authenticated originating chat's current KB.
// Proposals and saved definitions do not enable capture or adopt a processor.
func (s *Server) handleSDKKBLenses(w http.ResponseWriter, r *http.Request) {
	h := s.sdkChats
	h.mu.Lock()
	token := r.Header.Get("X-Chiso-Origin")
	chat := h.chats[h.originTokenChats[token]]
	if token == "" || chat == nil || chat.Archived || h.originTokens[chat.ID] != token || h.projects[chat.WorkspaceID] == nil {
		h.mu.Unlock()
		http.Error(w, "a current project chat capability is required", 403)
		return
	}
	project, chatID := chat.WorkspaceID, chat.ID
	selected := slices.Contains(h.librarySourcesLocked(chat), ownProjectMemory)
	h.mu.Unlock()
	store := h.memoryStore()
	lenses, revision, err := store.ReadLensCatalog(project)
	if err != nil {
		http.Error(w, "could not read KB lenses", 500)
		return
	}
	active, err := store.ReadCaptureSettings(project, 0)
	if err != nil {
		http.Error(w, "could not read active lens", 500)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodGet {
		writeSDKJSON(w, 200, map[string]any{"projectId": project, "presets": projectmemory.LensPresets(), "saved": lenses, "catalogRevision": revision, "active": active.LensSpec, "legacyCustom": active.LensSpec == nil, "policyRevision": active.Revision})
		return
	}
	var request struct {
		Spec             projectmemory.LensSpec `json:"spec"`
		ExpectedRevision uint64                 `json:"expectedRevision"`
		ClientRef        string                 `json:"clientRef"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 48<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil || decoder.Decode(new(any)) != io.EOF {
		http.Error(w, "invalid bounded lens definition", 400)
		return
	}
	if err := request.Spec.Validate(); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	switch r.PathValue("action") {
	case "propose":
		writeSDKJSON(w, 200, map[string]any{"spec": request.Spec, "instructions": request.Spec.Markdown(), "saved": false, "catalogRevision": revision, "policyRevision": active.Revision})
	case "save":
		h.mu.Lock()
		defer h.mu.Unlock()
		current := h.chats[chatID]
		if current == nil || current.Archived || current.WorkspaceID != project || h.originTokens[chatID] != token {
			http.Error(w, "the originating chat or KB scope changed", 409)
			return
		}
		record, head, err := store.SaveLensDefinition(project, request.ExpectedRevision, request.ClientRef, request.Spec)
		if errors.Is(err, projectmemory.ErrConflict) {
			http.Error(w, "lens definitions changed; list current lenses before saving", 409)
			return
		}
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		writeSDKJSON(w, 200, map[string]any{"saved": record, "catalogRevision": head, "activated": false, "captureChanged": false, "nextAction": "Select this saved lens in Project memory settings to use it."})
	case "preview":
		if !selected {
			http.Error(w, "select this project's memory in the chat Library before previewing its KB", 403)
			return
		}
		selection := s.memoryDefaultSelection()
		if err := memoryProcessorCapability(selection); err != nil {
			http.Error(w, err.Error(), 409)
			return
		}
		base, pages, err := store.DreamSnapshot(project)
		if err != nil {
			http.Error(w, "no eligible KB pages to preview", 409)
			return
		}
		previewLens := active
		previewLens.LensSpec = &request.Spec
		previewLens.Lens = request.Spec.Markdown()
		payload, err := json.Marshal(map[string]any{"lens": previewLens.Lens, "pages": pages, "baseRevision": base})
		if err != nil || len(payload) > 192<<10 {
			http.Error(w, "preview exceeds the bounded processing input", 400)
			return
		}
		cwd := filepath.Join(h.dir, "memory-processor")
		if os.MkdirAll(cwd, 0700) != nil {
			http.Error(w, "processor unavailable", 500)
			return
		}
		h.mu.Lock()
		current := h.chats[chatID]
		allowed := current != nil && !current.Archived && current.WorkspaceID == project && h.originTokens[chatID] == token && slices.Contains(h.librarySourcesLocked(current), ownProjectMemory)
		h.mu.Unlock()
		if !allowed {
			http.Error(w, "the originating chat's selected KB changed", 409)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
		defer cancel()
		result, err := h.processMemory(ctx, selection, "dream", cwd, payload)
		if err != nil {
			http.Error(w, "default AI could not produce a preview", 502)
			return
		}
		processor := projectmemory.ProcessorMetadata{Harness: selection.Harness, Provider: selection.Provider, Model: result.Model, Effort: selection.Effort}
		previewID := sdkID()
		proposal, err := projectmemory.ModelDreamProposal(project, previewID, base, previewLens, processor, pages, result.Output)
		if err != nil {
			http.Error(w, "default AI preview failed evidence validation", 422)
			return
		}
		h.mu.Lock()
		defer h.mu.Unlock()
		current = h.chats[chatID]
		if current == nil || current.Archived || current.WorkspaceID != project || h.originTokens[chatID] != token || !slices.Contains(h.librarySourcesLocked(current), ownProjectMemory) {
			http.Error(w, "the originating chat's selected KB changed", 409)
			return
		}
		writeSDKJSON(w, 200, map[string]any{"previewId": previewID, "processor": processor, "diff": proposal, "saved": false, "activated": false, "scope": "Eligible unpinned pages from this chat's selected project KB; no new conversation capture."})
	default:
		http.NotFound(w, r)
	}
}
