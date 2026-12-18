package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

type kbConnectionRequest struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Location    string `json:"location"`
	Ref         string `json:"ref"`
	Folder      string `json:"folder"`
	LensID      string `json:"lensId"`
	RefreshLens bool   `json:"refreshLens,omitempty"`
	Expected    uint64 `json:"expected"`
	RequestID   string `json:"requestId"`
}

func (s *Server) kbScope(r *http.Request) (projectmemory.Store, string, bool) {
	h := s.sdkChats
	project := r.PathValue("id")
	if project == "" {
		return h.installedMemory(), "installed", true
	}
	h.mu.Lock()
	exists := h.projects[project] != nil
	h.mu.Unlock()
	return h.memoryStore(), project, exists
}

func legacyKBLens() projectmemory.LensSpec {
	return projectmemory.LensSpec{ID: "legacy-project-lens", Name: "Custom lens", Purpose: "Keep the existing custom project lens.", Keep: []string{"Existing project lens rules"}, PageTypes: []string{"Existing project pages"}}
}

func (s *Server) kbConnections(store projectmemory.Store, scope string) ([]projectmemory.Connection, error) {
	heads, err := store.Heads(scope)
	if err != nil {
		return nil, err
	}
	rows := make([]projectmemory.Connection, 0, len(heads))
	for id, revision := range heads {
		if projectmemory.ReservedBundle(id) || projectmemory.InternalBundle(id) {
			continue
		}
		row, err := store.Connection(scope, id)
		if err != nil {
			return nil, err
		}
		if row == nil {
			snapshot, _, err := store.Read(scope, id, revision)
			if err != nil {
				return nil, err
			}
			preset, _ := projectmemory.LensPreset("project-handbook")
			kind := "archive"
			if id == projectmemory.LearnedBundle {
				kind = "project"
				policy, err := store.ReadCaptureSettings(scope, 0)
				if err != nil {
					return nil, err
				}
				if policy.LensSpec != nil {
					preset = *policy.LensSpec
				} else {
					preset = legacyKBLens()
				}
			}
			row = &projectmemory.Connection{ID: id, Name: snapshot.SourceTitle(), Kind: kind, Lens: preset, Version: revision, Content: revision}
		}
		copy := *row
		indexed, err := store.SourceIndexed(scope, *row)
		if err != nil {
			return nil, err
		}
		copy.Indexing = !indexed
		copy.Storage, copy.RequestHash = "", ""
		rows = append(rows, copy)
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Name < rows[j].Name })
	return rows, nil
}

func (s *Server) handleKBConnections(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "knowledge connections require a human browser", 403)
		return
	}
	store, scope, exists := s.kbScope(r)
	if !exists {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == http.MethodGet {
		if r.URL.Query().Get("lenses") == "true" {
			lenses := projectmemory.LensPresets()
			policy, err := store.ReadCaptureSettings(scope, 0)
			if err != nil {
				http.Error(w, "Project lens could not be read.", 500)
				return
			}
			if policy.LensSpec == nil {
				lenses = append(lenses, legacyKBLens())
			}
			custom, _, err := store.ReadLensCatalog(scope)
			if err != nil {
				http.Error(w, "Saved knowledge lenses could not be read.", 500)
				return
			}
			for _, item := range custom {
				lenses = append(lenses, item.Spec)
			}
			writeSDKJSON(w, 200, map[string]any{"lenses": lenses})
			return
		}
		rows, err := s.kbConnections(store, scope)
		if err != nil {
			http.Error(w, "Knowledge bases could not be loaded.", 500)
			return
		}
		writeSDKJSON(w, 200, rows)
		return
	}
	var req kbConnectionRequest
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10))
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil || d.Decode(new(any)) != io.EOF || len(req.Name) > 120 || len(req.Location) > 2048 || len(req.Ref) > 256 || len(req.Folder) > 500 || len(req.RequestID) > 128 || len(req.LensID) > 128 || strings.ContainsAny(req.Name, "\x00\r\n") {
		http.Error(w, "Invalid knowledge base configuration.", 400)
		return
	}
	if req.ID != "" && (!projectmemory.ValidIdentity(req.ID) || projectmemory.ReservedBundle(req.ID) || projectmemory.InternalBundle(req.ID)) {
		http.Error(w, "Invalid knowledge base identity.", 400)
		return
	}
	h := s.sdkChats
	h.mu.Lock()
	prior, err := store.Connection(scope, req.ID)
	if err != nil {
		h.mu.Unlock()
		http.Error(w, "Knowledge connection could not be read.", 500)
		return
	}
	if r.Method == http.MethodDelete {
		if req.ID == "" || req.Expected == 0 {
			h.mu.Unlock()
			http.Error(w, "A saved connection version is required.", 400)
			return
		}
		err = store.Disconnect(scope, req.ID, req.Expected)
		h.mu.Unlock()
		if err != nil {
			if errors.Is(err, projectmemory.ErrConflict) {
				http.Error(w, "Connection changed elsewhere. Reload before disconnecting.", 409)
			} else {
				http.Error(w, "Connection could not be disconnected.", 500)
			}
			return
		}
		w.WriteHeader(204)
		return
	}
	if req.RequestID == "" || !projectmemory.ValidIdentity(req.RequestID) {
		h.mu.Unlock()
		http.Error(w, "A request identity is required.", 400)
		return
	}
	// Creation identity is derived from the stable request ID, so a lost response
	// can be reconciled by retrying the original configuration without duplicates.
	if req.ID == "" {
		req.ID = "kb-" + req.RequestID
		prior, err = store.Connection(scope, req.ID)
	}
	if err != nil {
		h.mu.Unlock()
		http.Error(w, "Connection could not be read.", 500)
		return
	}
	encoded, _ := json.Marshal(req)
	hash := fmt.Sprintf("%x", sha256.Sum256(encoded))
	if prior != nil && prior.Request == req.RequestID {
		h.mu.Unlock()
		if prior.RequestHash != hash {
			http.Error(w, "Request identity reused for a different change.", 409)
			return
		}
		if prior.Disconnected {
			http.Error(w, "This connection was disconnected.", 409)
			return
		}
		writeSDKJSON(w, 200, prior)
		return
	}
	if prior != nil && (prior.Version != req.Expected || prior.Disconnected) {
		h.mu.Unlock()
		http.Error(w, "Connection changed elsewhere. Reload before saving.", 409)
		return
	}
	if prior == nil && req.Expected > 0 {
		_, head, readErr := store.Read(scope, req.ID, 0)
		if readErr != nil || head != req.Expected {
			h.mu.Unlock()
			http.Error(w, "Connection changed elsewhere. Reload before saving.", 409)
			return
		}
	}
	lens, valid := projectmemory.LensPreset(req.LensID)
	if req.LensID == "legacy-project-lens" && req.ID == projectmemory.LearnedBundle && req.Expected > 0 {
		policy, readErr := store.ReadCaptureSettings(scope, 0)
		if readErr == nil && policy.LensSpec == nil {
			lens, valid = legacyKBLens(), true
		}
	}

	if !valid {
		custom, _, readErr := store.ReadLensCatalog(scope)
		if readErr != nil {
			h.mu.Unlock()
			http.Error(w, "Saved lenses could not be read.", 500)
			return
		}
		for _, item := range custom {
			if item.Spec.ID == req.LensID {
				lens, valid = item.Spec, true
				break
			}
		}
		if !valid && prior != nil && prior.Lens.ID == req.LensID {
			lens, valid = prior.Lens, true
		}
	}
	if prior != nil && !req.RefreshLens && prior.Lens.ID == req.LensID {
		lens, valid = prior.Lens, true
	}
	h.mu.Unlock()
	if !valid {
		http.Error(w, "Choose an available knowledge lens.", 400)
		return
	}
	row := projectmemory.Connection{ID: req.ID, Name: strings.TrimSpace(req.Name), Kind: req.Kind, Location: strings.TrimSpace(req.Location), Ref: strings.TrimSpace(req.Ref), Folder: strings.TrimSpace(req.Folder), Lens: lens, Request: req.RequestID, RequestHash: hash}
	if prior != nil {
		row.Paused = prior.Paused
	}
	var snapshot *projectmemory.Bundle
	if req.Kind == "project" || req.Kind == "archive" {
		if req.Expected == 0 || row.Location != "" || row.Ref != "" || row.Folder != "" {
			http.Error(w, "This source does not have an external location.", 400)
			return
		}
		if prior != nil && prior.Kind != req.Kind {
			http.Error(w, "Source type cannot change.", 400)
			return
		}
		if prior == nil {
			if (req.ID == projectmemory.LearnedBundle) != (req.Kind == "project") {
				http.Error(w, "Invalid stored source type.", 400)
				return
			}
		}
	} else {
		if prior != nil && prior.Kind != row.Kind {
			http.Error(w, "Source type cannot change.", 400)
			return
		}
		if prior == nil || prior.Location != row.Location || prior.Ref != row.Ref || prior.Folder != row.Folder {
			ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
			defer cancel()
			snapshot, err = loadKBSource(ctx, &row)
			if err != nil {
				http.Error(w, err.Error(), 422)
				return
			}
		} else {
			row.ResolvedRef = prior.ResolvedRef
			// Repair a missing local index without replacing learned revisions.
			if row.Kind == "local" {
				if _, statErr := os.Lstat(filepath.Join(row.Location, "index.md")); os.IsNotExist(statErr) {
					ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
					defer cancel()
					if _, err := loadKBSource(ctx, &row); err != nil {
						http.Error(w, err.Error(), 422)
						return
					}
				}
			}
		}
	}
	if row.Name == "" {
		http.Error(w, "Enter a knowledge base name.", 400)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if scope != "installed" && h.projects[scope] == nil {
		http.NotFound(w, r)
		return
	}
	row, err = store.SaveConnection(scope, row, req.Expected, snapshot)
	if errors.Is(err, projectmemory.ErrConflict) {
		http.Error(w, "Connection changed elsewhere. Reload before saving.", 409)
		return
	}
	if errors.Is(err, fs.ErrNotExist) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "Knowledge base could not be saved.", 500)
		return
	}
	row.Storage, row.RequestHash = "", ""
	writeSDKJSON(w, 200, row)
}
