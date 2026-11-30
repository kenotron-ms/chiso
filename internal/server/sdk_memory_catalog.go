package server

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/kenotron-ms/muxterm/internal/projectmemory"
)

type memoryCatalogEntry struct {
	Title   string `json:"title"`
	Version string `json:"version"`
	URL     string `json:"url"`
	Digest  string `json:"digest"`
}

func (s *Server) handleSDKMemoryCatalog(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "memory catalogs require a human browser", http.StatusForbidden)
		return
	}
	var input struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&input); err != nil {
		http.Error(w, "invalid catalog address", http.StatusBadRequest)
		return
	}
	target, err := memoryArchiveURL(input.URL)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	data, err := fetchMemoryReference(r.Context(), target, 256<<10)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	var catalog struct {
		Bundles []memoryCatalogEntry `json:"bundles"`
	}
	if err := json.Unmarshal(data, &catalog); err != nil || catalog.Bundles == nil || len(catalog.Bundles) > 200 {
		http.Error(w, "invalid knowledge catalog", http.StatusBadRequest)
		return
	}
	for _, entry := range catalog.Bundles {
		_, err := memoryArchiveURL(entry.URL)
		if err != nil || !projectmemory.ValidArchiveDigest(entry.Digest) ||
			strings.TrimSpace(entry.Title) == "" || strings.TrimSpace(entry.Version) == "" {
			http.Error(w, "catalog entries require a title, version and pinned archive reference", http.StatusBadRequest)
			return
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, http.StatusOK, catalog.Bundles)
}
