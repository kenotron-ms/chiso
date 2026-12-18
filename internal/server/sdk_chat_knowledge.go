package server

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing/fstest"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

func chatKnowledgeID(chat string) string {
	return fmt.Sprintf("chat-%x", sha256.Sum256([]byte(chat)))
}

// Chat tools can narrow existing project capture to one destination. They
// cannot grant capture consent, attach another chat or change project defaults.
func (s *Server) handleChatKnowledge(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name     string  `json:"name"`
		Lens     string  `json:"lensId"`
		Paused   *bool   `json:"paused"`
		Expected *uint64 `json:"expectedVersion"`
		Ref      string  `json:"clientRef"`
	}
	if r.Method == http.MethodPost {
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		d.DisallowUnknownFields()
		if d.Decode(&req) != nil || d.Decode(new(any)) != io.EOF || req.Expected == nil || strings.TrimSpace(req.Ref) == "" || len(req.Ref) > 128 || len(req.Name) > 120 || strings.ContainsAny(req.Name, "\r\n\x00") || req.Paused == nil {
			http.Error(w, "Invalid chat KB settings", 400)
			return
		}
	}
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	token := r.Header.Get("X-Chiso-Origin")
	chat := h.chats[h.originTokenChats[token]]
	if token == "" || chat == nil || chat.Archived || h.originTokens[chat.ID] != token || h.projects[chat.WorkspaceID] == nil {
		http.Error(w, "Current project chat required", 403)
		return
	}
	project := chat.WorkspaceID
	store := h.memoryStore()
	id := chatKnowledgeID(chat.ID)
	row, err := store.Connection(project, id)
	if err != nil {
		http.Error(w, "Cannot read chat KB", 500)
		return
	}
	if row != nil && row.SourceChat != chat.ID {
		http.Error(w, "KB identity conflict", 409)
		return
	}
	settings, err := store.ReadCaptureSettings(project, 0)
	if err != nil {
		http.Error(w, "Cannot read project settings", 500)
		return
	}
	enabled := settings.Enabled && settings.Processor == "default" && !chat.MemoryExcluded
	attached := slices.Contains(h.librarySourcesLocked(chat), ownProjectMemory)
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodPost {
		if !*req.Paused && (!enabled || !attached) {
			http.Error(w, "Enable project learning and include project memory in this chat first", 409)
			return
		}
		raw, _ := json.Marshal(req)
		hash := fmt.Sprintf("%x", sha256.Sum256(raw))
		if row != nil && row.Disconnected {
			http.Error(w, "Chat KB disconnected", 409)
			return
		}
		if row != nil && row.Request == req.Ref {
			if row.RequestHash != hash {
				http.Error(w, "Request reference already used", 409)
				return
			}
		} else {
			var next projectmemory.Connection
			var snapshot *projectmemory.Bundle
			if row == nil {
				if *req.Expected != 0 || *req.Paused || strings.TrimSpace(req.Name) == "" || req.Lens == "" {
					http.Error(w, "Create with a name, lens and version zero", 400)
					return
				}
				next = projectmemory.Connection{ID: id, Kind: "project", SourceChat: chat.ID}
				title, _ := json.Marshal(strings.TrimSpace(req.Name))
				snapshot, err = projectmemory.ReadFolder(fstest.MapFS{"index.md": {Data: []byte("---\nokf_version: '0.3'\ntitle: " + string(title) + "\n---\n# Chat knowledge\n")}})
				if err != nil {
					http.Error(w, "Invalid KB name", 400)
					return
				}
			} else {
				if row.Version != *req.Expected {
					http.Error(w, "Read current chat KB settings", 409)
					return
				}
				next = *row
			}
			if req.Name != "" {
				next.Name = strings.TrimSpace(req.Name)
			}
			if req.Lens != "" {
				lens, ok := projectmemory.LensPreset(req.Lens)
				if !ok {
					saved, _, err := store.ReadLensCatalog(project)
					if err != nil {
						http.Error(w, "Cannot read lenses", 500)
						return
					}
					for _, item := range saved {
						if item.Spec.ID == req.Lens {
							lens, ok = item.Spec, true
							break
						}
					}
				}
				if !ok {
					http.Error(w, "Unknown KB lens", 400)
					return
				}
				next.Lens = lens
			}
			next.Paused = *req.Paused
			next.Request, next.RequestHash = req.Ref, hash
			saved, err := store.SaveConnection(project, next, *req.Expected, snapshot)
			if errors.Is(err, projectmemory.ErrConflict) {
				http.Error(w, "Read current chat KB settings", 409)
				return
			}
			if err != nil {
				http.Error(w, "Cannot save chat KB", 500)
				return
			}
			row = &saved
		}
	}
	result := map[string]any{"projectLearning": settings.Enabled, "chatExcluded": chat.MemoryExcluded, "projectLibrarySelected": attached, "processor": settings.Processor, "version": 0, "destination": "project defaults", "projectVisible": true}
	if row != nil && !row.Disconnected {
		result["destination"] = row.ID
		result["name"] = row.Name
		result["lensId"] = row.Lens.ID
		result["version"] = row.Version
		result["contentRevision"] = row.Content
		result["paused"] = row.Paused
		result["learning"] = enabled && !row.Paused
		result["since"] = row.ObservedAt
	}
	writeSDKJSON(w, 200, result)
}
