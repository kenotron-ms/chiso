package server

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path/filepath"
	"strconv"

	"github.com/kenotron-ms/muxterm/internal/projectmemory"
)

func (s *Server) handleSDKProjectMemory(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "project memory requires a human browser", http.StatusForbidden)
		return
	}
	host := s.sdkChats
	project, bundle := r.PathValue("id"), r.PathValue("bundle")
	host.mu.Lock()
	exists := host.projects[project] != nil
	host.mu.Unlock()
	if !exists || !projectmemory.ValidIdentity(bundle) {
		http.NotFound(w, r)
		return
	}

	store := projectmemory.NewStore(filepath.Join(host.dir, "project-memory"))
	w.Header().Set("Cache-Control", "no-store")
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
		if host.projects[project] == nil {
			http.NotFound(w, r)
			return
		}
		revision, err := store.Save(project, bundle, expected, snapshot)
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
	snapshot, revision, err := store.Read(project, bundle, requested)
	if errors.Is(err, fs.ErrNotExist) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "memory revision could not be read", http.StatusInternalServerError)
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
