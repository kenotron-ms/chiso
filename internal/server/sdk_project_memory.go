package server

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"

	"github.com/kenotron-ms/muxterm/internal/projectmemory"
)

func (h *sdkChatHost) projectMemory() projectmemory.Store {
	return projectmemory.NewStore(filepath.Join(h.dir, "project-memory"))
}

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
		store = host.projectMemory()
	}
	bundle := r.PathValue("bundle")
	if bundle != "" && (!projectmemory.ValidIdentity(bundle) || (r.PathValue("id") == "" && (bundle == ownProjectMemory || bundle == "search"))) {
		http.NotFound(w, r)
		return
	}

	w.Header().Set("Cache-Control", "no-store")
	if bundle == "" {
		s.writeMemoryInventory(w, store, scope, r.PathValue("id") != "")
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
		snapshot, err := projectmemory.ReadZIP(bytes.NewReader(body), int64(len(body)))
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
	if page := r.URL.Query().Get("page"); page != "" {
		if _, ok := snapshot.Page(page); !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_ = snapshot.WriteFiles(func(name string, content []byte) error {
			if name == page {
				_, err := w.Write(content)
				return err
			}
			return nil
		})
		return
	}
	var archive bytes.Buffer
	if err := snapshot.WriteZIP(&archive); err != nil {
		http.Error(w, "memory revision could not be exported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", bundle+".zip"))
	w.Header().Set("X-Muxterm-Memory-Revision", strconv.FormatUint(revision, 10))
	_, _ = w.Write(archive.Bytes())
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

func (s *Server) writeMemoryInventory(w http.ResponseWriter, store projectmemory.Store, scope string, includePages bool) {
	heads, err := store.Heads(scope)
	if err != nil {
		http.Error(w, "memory inventory could not be read", http.StatusInternalServerError)
		return
	}
	sources := make([]sdkMemorySource, 0, len(heads))
	for id, revision := range heads {
		snapshot, _, err := store.Read(scope, id, revision)
		if err != nil {
			http.Error(w, "memory bundle could not be read", http.StatusInternalServerError)
			return
		}
		index := snapshot.Index()
		source := sdkMemorySource{ID: id, Title: index.Title, Version: index.Version, Revision: revision}
		if includePages {
			_ = snapshot.WriteFiles(func(name string, _ []byte) error {
				if page, ok := snapshot.Page(name); ok {
					source.Pages = append(source.Pages, sdkMemoryPage{Path: name, Title: page.Title})
				}
				return nil
			})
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
