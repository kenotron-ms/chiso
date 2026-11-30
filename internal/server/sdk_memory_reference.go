package server

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"time"

	"github.com/kenotron-ms/muxterm/internal/projectmemory"
)

var memoryReferenceClient = safeRemoteHTTPClient(30 * time.Second)

// memoryArchiveURL accepts a direct archive address or a GitHub file at
// an immutable commit. It never forwards application credentials.
func memoryArchiveURL(raw string) (*url.URL, error) {
	target, err := validatedPublicURL(raw)
	if err != nil || !strings.EqualFold(target.Hostname(), "github.com") {
		return target, err
	}
	parts := strings.SplitN(strings.TrimPrefix(target.Path, "/"), "/", 5)
	if len(parts) != 5 || parts[2] != "blob" || len(parts[3]) != 40 || target.RawQuery != "" {
		return nil, errors.New("GitHub archive URL must identify a file at a full commit SHA")
	}
	if _, err := hex.DecodeString(parts[3]); err != nil {
		return nil, errors.New("invalid GitHub commit SHA")
	}
	for _, part := range append(parts[:2:2], strings.Split(parts[4], "/")...) {
		if part == "" || part == "." || part == ".." || strings.ContainsRune(part, '\\') {
			return nil, errors.New("invalid GitHub archive path")
		}
	}
	return &url.URL{
		Scheme: "https",
		Host:   "raw.githubusercontent.com",
		Path:   "/" + strings.Join([]string{parts[0], parts[1], parts[3], parts[4]}, "/"),
	}, nil
}

func (s *Server) handleSDKMemoryReference(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "memory references require a human browser", http.StatusForbidden)
		return
	}
	var input struct {
		URL             string `json:"url"`
		Digest          string `json:"digest"`
		ConnectedGitHub bool   `json:"connectedGitHub"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&input); err != nil {
		http.Error(w, "invalid archive reference", http.StatusBadRequest)
		return
	}
	if strings.HasPrefix(input.URL, "s3://") {
		store, err := configuredMemoryS3()
		if err != nil {
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
			return
		}
		expected := (&url.URL{Scheme: "s3", Host: store.bucket, Path: "/" + store.archiveName(input.Digest)}).String()
		if !projectmemory.ValidArchiveDigest(input.Digest) || expected != input.URL {
			http.Error(w, "reference must match the configured S3 bucket and archive receipt", http.StatusBadRequest)
			return
		}
		data, err := store.read(r.Context(), input.Digest)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		writeMemoryReference(w, data)
		return
	}
	target, err := memoryArchiveURL(input.URL)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	fetch := fetchMemoryReference
	if input.ConnectedGitHub {
		original, _ := url.Parse(input.URL)
		if !strings.EqualFold(original.Hostname(), "github.com") {
			http.Error(w, "GitHub connection requires a GitHub commit link", http.StatusBadRequest)
			return
		}
		fetch = fetchConnectedGitHubArchive
	}
	digest := input.Digest
	if digest == "" {
		manifest, err := readMemoryManifest(r.Context(), target, fetch)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		target = target.ResolveReference(&url.URL{Path: manifest.Archive})
		digest = manifest.Digest
	}
	if !projectmemory.ValidArchiveDigest(digest) {
		http.Error(w, "a SHA-256 digest is required", http.StatusBadRequest)
		return
	}
	data, err := fetch(r.Context(), target, projectmemory.MaxZIPBytes)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	if _, err := projectmemory.ReadPinnedArchive(data, digest); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeMemoryReference(w, data)
}

func writeMemoryReference(w http.ResponseWriter, data []byte) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", "attachment; filename=knowledge.zip")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(data)
}

// memoryManifest is portable across GitHub commit paths and object storage.
// A sibling archive keeps the manifest on the same origin and revision.
type memoryManifest struct {
	Bundle  string `json:"bundle"`
	Version string `json:"version"`
	Archive string `json:"archive"`
	Digest  string `json:"digest"`
}

func readMemoryManifest(ctx context.Context, target *url.URL, fetch func(context.Context, *url.URL, int64) ([]byte, error)) (memoryManifest, error) {
	var manifest memoryManifest
	data, err := fetch(ctx, target, 64<<10)
	if err != nil {
		return manifest, err
	}
	if err := json.Unmarshal(data, &manifest); err != nil ||
		!projectmemory.ValidIdentity(manifest.Bundle) || strings.TrimSpace(manifest.Version) == "" ||
		!strings.HasSuffix(manifest.Archive, ".zip") || strings.ContainsAny(manifest.Archive, "/\\:%?#") ||
		!projectmemory.ValidArchiveDigest(manifest.Digest) {
		return manifest, errors.New("invalid knowledge manifest")
	}
	return manifest, nil
}

func fetchMemoryReference(ctx context.Context, target *url.URL, limit int64) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, errors.New("invalid knowledge reference URL")
	}
	response, err := memoryReferenceClient.Do(request)
	if err != nil {
		return nil, errors.New("knowledge reference could not be retrieved")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, errors.New("knowledge reference destination did not return a file")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("knowledge reference exceeds its size limit or could not be read")
	}
	return data, nil
}

func fetchConnectedGitHubArchive(ctx context.Context, target *url.URL, limit int64) ([]byte, error) {
	parts := strings.SplitN(strings.TrimPrefix(target.Path, "/"), "/", 4)
	if target.Host != "raw.githubusercontent.com" || len(parts) != 4 ||
		!validWorkGitHubRepoPart(parts[0]) || !validWorkGitHubRepoPart(parts[1]) {
		return nil, errors.New("invalid connected GitHub reference")
	}
	gh, err := githubBinary("gh")
	if err != nil {
		return nil, errors.New("connect GitHub in Connections first")
	}
	endpoint := url.URL{Path: "repos/" + parts[0] + "/" + parts[1] + "/contents/" + parts[3], RawQuery: url.Values{"ref": {parts[2]}}.Encode()}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, gh, "api", "--hostname", "github.com", "--method", "GET", "-H", "Accept: application/vnd.github.raw+json", endpoint.String())
	cmd.Env = githubEnvironment()
	output, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return nil, errors.New("GitHub retrieval could not start")
	}
	data, err := io.ReadAll(io.LimitReader(output, limit+1))
	if err != nil || int64(len(data)) > limit {
		cancel()
		_ = cmd.Wait()
		return nil, errors.New("GitHub file exceeds its size limit or could not be read")
	}
	if err := cmd.Wait(); err != nil {
		return nil, errors.New("connected GitHub account could not read this file")
	}
	return data, nil
}
