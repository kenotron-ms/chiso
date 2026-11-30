package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/kenotron-ms/muxterm/internal/projectmemory"
)

func (s *Server) handleSDKMemoryPublish(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "memory publication requires a human browser", http.StatusForbidden)
		return
	}
	var input struct {
		Repository string   `json:"repository"`
		Branch     string   `json:"branch"`
		Visibility string   `json:"visibility"`
		Revision   uint64   `json:"revision"`
		Pages      []string `json:"pages"`
		Digest     string   `json:"digest"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&input); err != nil {
		http.Error(w, "invalid publication request", http.StatusBadRequest)
		return
	}
	owner, repo, ok := strings.Cut(input.Repository, "/")
	if (input.Repository != "s3" && (!ok || !validWorkGitHubRepoPart(owner) || !validWorkGitHubRepoPart(repo))) ||
		(input.Visibility != "public" && input.Visibility != "private") ||
		input.Revision == 0 || !projectmemory.ValidArchiveDigest(input.Digest) {
		http.Error(w, "review the destination and selected revision before publishing", http.StatusBadRequest)
		return
	}
	project, bundle := r.PathValue("id"), r.PathValue("bundle")
	host := s.sdkChats
	host.mu.Lock()
	exists := host.projects[project] != nil
	host.mu.Unlock()
	if !exists || !projectmemory.ValidIdentity(bundle) || projectmemory.ReservedBundle(bundle) {
		http.NotFound(w, r)
		return
	}
	snapshot, _, err := host.memoryStore().Read(project, bundle, input.Revision)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	selected, err := snapshot.SelectPages(input.Pages)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	data, digest, err := selected.Archive()
	if err != nil || digest != input.Digest {
		http.Error(w, "archive changed since review", http.StatusConflict)
		return
	}

	if input.Repository == "s3" {
		store, err := configuredMemoryS3()
		if err != nil {
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
			return
		}
		if input.Visibility != "private" {
			http.Error(w, "select private for configured S3 publication", http.StatusBadRequest)
			return
		}
		reference, err := store.publish(r.Context(), digest, data)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeSDKJSON(w, http.StatusOK, map[string]string{"url": reference, "digest": digest})
		return
	}

	gh, err := githubBinary("gh")
	if err != nil {
		http.Error(w, "Connect GitHub in Connections first", http.StatusUnauthorized)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	repository := "repos/" + owner + "/" + repo
	var destination struct {
		Visibility string `json:"visibility"`
	}
	if err := workGitHubAPI(ctx, gh, "GET", repository, nil, &destination); err != nil {
		http.Error(w, "GitHub destination could not be inspected", http.StatusBadGateway)
		return
	}
	if destination.Visibility != input.Visibility {
		http.Error(w, "GitHub destination visibility differs from the reviewed visibility", http.StatusConflict)
		return
	}
	// GitHub's Contents API can create files of up to 100 MB. The OKF
	// archive limit is lower, and the digest-derived path needs no overwrite.
	filename := "knowledge/" + strings.TrimPrefix(digest, "sha256:") + ".zip"
	var result struct {
		Commit struct {
			SHA string `json:"sha"`
		} `json:"commit"`
	}
	payload := map[string]string{
		"message": "Publish selected OKF knowledge pages",
		"content": base64.StdEncoding.EncodeToString(data),
	}
	if input.Branch != "" {
		payload["branch"] = input.Branch
	}
	if err := workGitHubAPI(ctx, gh, "PUT", repository+"/contents/"+filename, payload, &result); err != nil || result.Commit.SHA == "" {
		http.Error(w, "GitHub publication could not be confirmed", http.StatusBadGateway)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, http.StatusOK, map[string]string{
		"url":    "https://github.com/" + owner + "/" + repo + "/blob/" + result.Commit.SHA + "/" + filename,
		"digest": digest,
	})
}
