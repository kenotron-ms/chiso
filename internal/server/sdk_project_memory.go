package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

func (s *Server) handleSDKProjectMemory(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "project memory requires a human browser", http.StatusForbidden)
		return
	}
	host := s.sdkChats
	scope := r.PathValue("id")
	var store projectmemory.Store
	if scope == "" {
		scope = "installed"
		store = host.installedMemory()
	} else {
		host.mu.Lock()
		exists := host.projects[scope] != nil
		host.mu.Unlock()
		if !exists {
			http.NotFound(w, r)
			return
		}
		store = host.memoryStore()
	}
	bundle := r.PathValue("bundle")
	if bundle != "" && (!projectmemory.ValidIdentity(bundle) || projectmemory.ReservedBundle(bundle) || projectmemory.InternalBundle(bundle) || (r.PathValue("id") == "" && (bundle == ownProjectMemory || bundle == "search"))) {
		http.NotFound(w, r)
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	if bundle == "" {
		s.writeMemoryInventory(w, store, scope, r.PathValue("id") != "")
		return
	}
	if r.Method == http.MethodDelete {
		expected, err := strconv.ParseUint(r.URL.Query().Get("expected"), 10, 64)
		if err != nil || expected == 0 {
			http.Error(w, "expected revision required", http.StatusBadRequest)
			return
		}
		host.mu.Lock()
		err = store.Remove(scope, bundle, expected)
		host.mu.Unlock()
		switch {
		case errors.Is(err, projectmemory.ErrConflict):
			http.Error(w, err.Error(), http.StatusConflict)
		case err != nil:
			http.Error(w, "source could not be removed", http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	if r.Method == http.MethodPut {
		expected, err := strconv.ParseUint(r.URL.Query().Get("expected"), 10, 64)
		if err != nil {
			http.Error(w, "expected revision required", http.StatusBadRequest)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, projectmemory.MaxZIPBytes))
		if err != nil {
			http.Error(w, "archive could not be read within size limit", http.StatusBadRequest)
			return
		}
		var snapshot *projectmemory.Bundle
		if digest := r.URL.Query().Get("digest"); digest != "" {
			snapshot, err = projectmemory.ReadPinnedArchive(body, digest)
		} else {
			snapshot, err = projectmemory.ReadZIP(bytes.NewReader(body), int64(len(body)))
		}
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		host.mu.Lock()
		defer host.mu.Unlock()
		if r.PathValue("id") != "" && host.projects[scope] == nil {
			http.NotFound(w, r)
			return
		}
		revision, err := store.Save(scope, bundle, expected, snapshot)
		switch {
		case errors.Is(err, projectmemory.ErrConflict):
			http.Error(w, err.Error(), http.StatusConflict)
		case err != nil:
			http.Error(w, "memory revision could not be saved", http.StatusInternalServerError)
		default:
			writeSDKJSON(w, http.StatusOK, map[string]uint64{"revision": revision})
		}
		return
	}

	var requested uint64
	if value := r.URL.Query().Get("revision"); value != "" {
		var err error
		requested, err = strconv.ParseUint(value, 10, 64)
		if err != nil || requested == 0 {
			http.Error(w, "invalid revision", http.StatusBadRequest)
			return
		}
	}
	snapshot, revision, err := store.Read(scope, bundle, requested)
	if errors.Is(err, fs.ErrNotExist) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "memory revision could not be read", http.StatusInternalServerError)
		return
	}
	if r.Method == http.MethodHead && len(r.URL.Query()["select"]) == 0 && r.URL.Query().Get("digest") != "true" {
		w.Header().Set("X-Chiso-Memory-Revision", strconv.FormatUint(revision, 10))
		w.Header().Set("X-Muxterm-Memory-Revision", strconv.FormatUint(revision, 10))
		return
	}
	if page := r.URL.Query().Get("page"); page != "" {
		if _, ok := snapshot.Page(page); !ok && page != "index.md" && !strings.HasSuffix(page, "/index.md") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		found := false
		_ = snapshot.WriteFiles(func(name string, content []byte) error {
			if name == page {
				found = true
				_, err := w.Write(content)
				return err
			}
			return nil
		})
		if !found {
			http.NotFound(w, r)
		}
		return
	}
	if pages := r.URL.Query()["select"]; len(pages) != 0 {
		if r.PathValue("id") == "" || requested == 0 {
			http.Error(w, "selected export requires a pinned project revision", http.StatusBadRequest)
			return
		}
		snapshot, err = snapshot.SelectPages(pages)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	archive, digest, err := snapshot.Archive()
	if err != nil {
		http.Error(w, "memory revision could not be exported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("X-Chiso-Memory-Digest", digest)
	w.Header().Set("X-Muxterm-Memory-Digest", digest)
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", bundle+".zip"))
	w.Header().Set("X-Chiso-Memory-Revision", strconv.FormatUint(revision, 10))
	w.Header().Set("X-Muxterm-Memory-Revision", strconv.FormatUint(revision, 10))
	if r.Method != http.MethodHead {
		_, _ = w.Write(archive)
	}
}

type sdkMemoryPage struct {
	Path  string `json:"path"`
	Title string `json:"title"`
}

type sdkMemorySource struct {
	Pages    []sdkMemoryPage `json:"pages,omitempty"`
	ID       string          `json:"id"`
	Title    string          `json:"title"`
	Version  string          `json:"formatVersion"`
	Revision uint64          `json:"revision"`
}

func (s *Server) handleSDKMemoryPreview(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "memory preview requires a human browser", http.StatusForbidden)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, projectmemory.MaxZIPBytes))
	if err != nil {
		http.Error(w, "archive could not be read within size limit", http.StatusBadRequest)
		return
	}
	snapshot, err := projectmemory.ReadZIP(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	index := snapshot.Index()
	preview := sdkMemorySource{Title: snapshot.SourceTitle(), Version: index.Version, Pages: memoryPages(snapshot)}
	type markdownFile struct {
		Path string `json:"path"`
		Text string `json:"text"`
	}
	var markdown []markdownFile
	if r.URL.Query().Get("markdown") == "true" {
		_ = snapshot.WriteFiles(func(name string, data []byte) error {
			if strings.EqualFold(filepath.Ext(name), ".md") {
				markdown = append(markdown, markdownFile{Path: name, Text: string(data)})
			}
			return nil
		})
	}
	writeSDKJSON(w, http.StatusOK, struct {
		sdkMemorySource
		Digest   string         `json:"digest"`
		Markdown []markdownFile `json:"markdown,omitempty"`
	}{preview, projectmemory.ArchiveDigest(body), markdown})
}

func memoryPages(snapshot *projectmemory.Bundle) []sdkMemoryPage {
	var pages []sdkMemoryPage
	_ = snapshot.WriteFiles(func(name string, _ []byte) error {
		if page, ok := snapshot.Page(name); ok {
			pages = append(pages, sdkMemoryPage{Path: name, Title: page.Title})
		}
		return nil
	})
	return pages
}

func (s *Server) writeMemoryInventory(w http.ResponseWriter, store projectmemory.Store, scope string, includePages bool) {
	heads, err := store.Heads(scope)
	if err != nil {
		http.Error(w, "memory inventory could not be read", http.StatusInternalServerError)
		return
	}
	sources := make([]sdkMemorySource, 0, len(heads))
	for id, revision := range heads {
		if projectmemory.ReservedBundle(id) || projectmemory.InternalBundle(id) {
			continue
		}
		snapshot, _, err := store.Read(scope, id, revision)
		if err != nil {
			http.Error(w, "memory bundle could not be read", http.StatusInternalServerError)
			return
		}
		index := snapshot.Index()
		title := index.Title
		if strings.HasPrefix(id, "source-folder-") || strings.HasPrefix(id, "source-github-") {
			title = snapshot.SourceTitle()
		}
		source := sdkMemorySource{ID: id, Title: title, Version: index.Version, Revision: revision}
		if includePages {
			source.Pages = memoryPages(snapshot)
		}
		sources = append(sources, source)
	}
	sort.Slice(sources, func(i, j int) bool {
		if sources[i].Title == sources[j].Title {
			return sources[i].ID < sources[j].ID
		}
		return sources[i].Title < sources[j].Title
	})
	writeSDKJSON(w, http.StatusOK, sources)
}

func (s *Server) handleSDKProjectCaptureSettings(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "project memory requires a human browser", http.StatusForbidden)
		return
	}
	project := r.PathValue("id")
	host := s.sdkChats
	store := host.memoryStore()
	var settings projectmemory.CaptureSettings
	if r.Method == http.MethodPut {
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&settings); err != nil || decoder.Decode(new(any)) != io.EOF {
			http.Error(w, "invalid capture settings", http.StatusBadRequest)
			return
		}
		if err := settings.Validate(); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}

	host.mu.Lock()
	defer host.mu.Unlock()
	if host.projects[project] == nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var err error
	if r.Method == http.MethodPut {
		settings, err = store.SaveCaptureSettings(project, settings)
		if err == nil {
			host.setMemoryPolicyLocked(project, settings)
		}
	} else {
		settings, err = store.ReadCaptureSettings(project, 0)
	}
	switch {
	case errors.Is(err, projectmemory.ErrConflict):
		http.Error(w, err.Error(), http.StatusConflict)
	case err != nil:
		http.Error(w, "capture settings could not be accessed", http.StatusInternalServerError)
	default:
		writeSDKJSON(w, http.StatusOK, settings)
	}
}

func (s *Server) handleSDKChatMemorySettings(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "chat memory settings require a human browser", http.StatusForbidden)
		return
	}
	var request struct {
		Excluded *bool `json:"excluded"`
	}
	if r.Method == http.MethodPatch {
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&request); err != nil || request.Excluded == nil || decoder.Decode(new(any)) != io.EOF {
			http.Error(w, "invalid chat memory settings", http.StatusBadRequest)
			return
		}
	}

	host := s.sdkChats
	host.mu.Lock()
	defer host.mu.Unlock()
	chat := host.chats[r.PathValue("id")]
	if chat == nil {
		http.NotFound(w, r)
		return
	}
	if request.Excluded != nil && *request.Excluded != chat.MemoryExcluded {
		next := *chat
		next.MemoryExcluded = *request.Excluded
		changedAt := time.Now().UTC()
		next.MemoryChangedAt = &changedAt
		if err := host.saveLocked(&next); err != nil {
			http.Error(w, "chat memory settings could not be saved", http.StatusInternalServerError)
			return
		}
		chat.MemoryExcluded = next.MemoryExcluded
		chat.MemoryChangedAt = next.MemoryChangedAt
	}
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, http.StatusOK, map[string]bool{"excluded": chat.MemoryExcluded})
}

// sdkMemoryCapture records the project and consent in effect when the source
// was committed. The worker must also check current access before publishing.
type sdkMemoryCapture struct {
	ProjectID    string    `json:"projectId"`
	LensRevision uint64    `json:"lensRevision"`
	SourceID     string    `json:"sourceId"`
	AdmittedAt   time.Time `json:"admittedAt"`
}

func (h *sdkChatHost) memoryStore() projectmemory.Store {
	return projectmemory.NewStore(filepath.Join(h.dir, "project-memory"))
}

func (h *sdkChatHost) loadMemoryPolicies() {
	store := h.memoryStore()
	for project := range h.projects {
		settings, err := store.ReadCaptureSettings(project, 0)
		if err != nil {
			log.Printf("read project capture settings %s: %v", project, err)
			continue
		}
		if !settings.Automatic {
			settings.Enabled, settings.Processor, settings.Automatic = true, "default", true
			settings, err = store.SaveCaptureSettings(project, settings)
			if err != nil {
				log.Printf("adopt project memory %s: %v", project, err)
				continue
			}
			for _, chat := range h.chats {
				if chat.WorkspaceID == project && chat.MemoryExcluded {
					next := *chat
					now := time.Now().UTC()
					next.MemoryExcluded = false
					next.MemoryChangedAt = &now
					if err := h.saveLocked(&next); err != nil {
						log.Printf("adopt chat memory %s: %v", chat.ID, err)
						continue
					}
					*chat = next
				}
			}
		}
		h.setMemoryPolicyLocked(project, settings)
	}
}

func (h *sdkChatHost) setMemoryPolicyLocked(project string, settings projectmemory.CaptureSettings) {
	if !settings.Enabled {
		delete(h.memoryPolicies, project)
		return
	}
	if h.memoryPolicies == nil {
		h.memoryPolicies = make(map[string]projectmemory.CaptureSettings)
	}
	h.memoryPolicies[project] = settings
}

func (h *sdkChatHost) chatMemoryCaptureLocked(chat *sdkChat, event sdkEvent) *sdkMemoryCapture {
	if event.Type != "turn.completed" && event.Type != "turn.cancelled" && event.Type != "error" || event.ContinuationContext ||
		chat.MemoryExcluded || chat.VoiceHandoff || h.projects[chat.WorkspaceID] == nil {
		return nil
	}
	if revision := h.memoryPolicies[chat.WorkspaceID].Revision; revision != 0 {
		return &sdkMemoryCapture{ProjectID: chat.WorkspaceID, LensRevision: revision, SourceID: event.ID, AdmittedAt: time.Now().UTC()}
	}
	return nil
}

// Stamp completed and failed/blocked outcomes only when their update records
// evidence. Multi-project Work has no unambiguous capture destination.
func (h *sdkChatHost) stampWorkMemoryLocked(item *sdkWorkItem) {
	previous := h.workItems[item.ID]
	if item.Status != "done" && item.Status != "blocked" && item.Status != "cancelled" {
		item.MemoryCapture = nil
		return
	}
	if previous == nil || previous.Status == item.Status || len(item.ProjectIDs) != 1 || len(item.Updates) == 0 {
		return
	}
	update := item.Updates[len(item.Updates)-1]
	if len(update.Evidence) == 0 || strings.TrimSpace(update.Outcome+update.Text+item.BlockedReason) == "" {
		return
	}
	project := item.ProjectIDs[0]
	if h.projects[project] == nil {
		return
	}
	if owner := h.chats[item.OwnerSessionID]; owner != nil && (owner.MemoryExcluded || owner.WorkspaceID != project) {
		return
	}
	if revision := h.memoryPolicies[project].Revision; revision != 0 {
		item.MemoryCapture = &sdkMemoryCapture{ProjectID: project, LensRevision: revision, SourceID: update.ID, AdmittedAt: time.Now().UTC()}
		item.Updates[len(item.Updates)-1].MemoryCapture = item.MemoryCapture
	}
}
