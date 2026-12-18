package server

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

// Resolve the folder into an archive in memory. Installation uses the exact
// bytes returned here, so edits after review cannot change what is installed.
func (s *Server) handleSDKMemoryFolder(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "memory source review requires a human browser", http.StatusForbidden)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	path := r.URL.Query().Get("path")
	if !filepath.IsAbs(path) {
		http.Error(w, "Select an absolute folder path.", http.StatusBadRequest)
		return
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		http.Error(w, "The selected folder could not be opened.", http.StatusBadRequest)
		return
	}
	defer root.Close()
	_, statErr := root.Stat("index.md")
	if statErr != nil && !os.IsNotExist(statErr) {
		http.Error(w, "Cannot inspect index.md", 422)
		return
	}
	bundle, err := projectmemory.LocalFolder(root, filepath.Base(path))
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	archive, digest, err := bundle.Archive()
	if err != nil {
		http.Error(w, "The selected folder could not be archived.", http.StatusUnprocessableEntity)
		return
	}
	if expected := r.URL.Query().Get("initialize"); expected != "" {
		if expected != digest {
			http.Error(w, "Folder changed. Preview again.", 409)
			return
		}
		if os.IsNotExist(statErr) {
			if err = bundle.CreateIndex(root); err != nil {
				http.Error(w, err.Error(), 422)
				return
			}
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if os.IsNotExist(statErr) {
		w.Header().Set("X-Chiso-Create-Index", "true")
	}
	w.Header().Set("Content-Type", "application/zip")
	_, _ = w.Write(archive)
}

var memoryGitHubSHA = regexp.MustCompile(`^[a-f0-9]{40}$`)

func (s *Server) handleSDKMemoryGitHub(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "memory source review requires a human browser", http.StatusForbidden)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	query := r.URL.Query()
	owner, repo, ok := strings.Cut(query.Get("repo"), "/")
	ref, folder := query.Get("ref"), strings.Trim(query.Get("folder"), "/")
	if !ok || !validWorkGitHubRepoPart(owner) || !validWorkGitHubRepoPart(repo) ||
		ref == "" || ref == "." || ref == ".." || len(ref) > 256 || (folder != "" && (!fs.ValidPath(folder) || folder == "." || strings.Contains(folder, "\\"))) {
		http.Error(w, "Enter a GitHub owner/repository, ref and optional relative folder.", http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	base := "repos/" + owner + "/" + repo
	connected := query.Get("connected") == "true"
	commit, err := memoryGitHubGET(ctx, base+"/commits/"+url.PathEscape(ref), connected, 4<<20)
	var revision struct{ SHA string }
	if err != nil || json.Unmarshal(commit, &revision) != nil || !memoryGitHubSHA.MatchString(revision.SHA) {
		http.Error(w, "GitHub repository or ref could not be resolved. Check the ref and your GitHub connection.", http.StatusBadGateway)
		return
	}
	data, err := memoryGitHubGET(ctx, base+"/zipball/"+revision.SHA, connected, projectmemory.MaxZIPBytes)
	if err != nil {
		http.Error(w, "GitHub could not return the repository within the archive limit.", http.StatusBadGateway)
		return
	}
	repoArchive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		http.Error(w, "GitHub returned an invalid archive.", http.StatusBadGateway)
		return
	}
	var subset bytes.Buffer
	writer := zip.NewWriter(&subset)
	prefix := folder
	if prefix != "" {
		prefix += "/"
	}
	hasIndex := false
	for _, entry := range repoArchive.File {
		_, name, _ := strings.Cut(entry.Name, "/")
		name, included := strings.CutPrefix(name, prefix)
		if !included || entry.FileInfo().IsDir() || !projectmemory.SourceFile(name) {
			continue
		}
		hasIndex = hasIndex || name == "index.md"
		scoped := *entry
		scoped.Name = name
		if err := writer.Copy(&scoped); err != nil {
			http.Error(w, "GitHub folder could not be read.", http.StatusBadGateway)
			return
		}
	}
	if !hasIndex {
		http.Error(w, "No OKF pages recognized. Select a folder with an OKF index.md.", http.StatusUnprocessableEntity)
		return
	}
	if err := writer.Close(); err != nil {
		http.Error(w, "GitHub folder could not be read.", http.StatusBadGateway)
		return
	}
	bundle, err := projectmemory.ReadZIP(bytes.NewReader(subset.Bytes()), int64(subset.Len()))
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	archive, _, err := bundle.Archive()
	if err != nil {
		http.Error(w, "GitHub folder could not be archived.", http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("X-Memory-Revision", revision.SHA)
	w.Header().Set("Content-Type", "application/zip")
	_, _ = w.Write(archive)
}

func memoryGitHubGET(ctx context.Context, endpoint string, connected bool, limit int64) ([]byte, error) {
	if connected {
		gh, err := githubBinary("gh")
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithCancel(ctx)
		defer cancel()
		cmd := exec.CommandContext(ctx, gh, "api", "--hostname", "github.com", "--method", "GET", endpoint)
		cmd.Env = githubEnvironment()
		output, err := cmd.StdoutPipe()
		if err != nil {
			return nil, err
		}
		if err := cmd.Start(); err != nil {
			return nil, err
		}
		data, err := readMemoryGitHub(output, limit)
		if err != nil {
			cancel()
		}
		if waitErr := cmd.Wait(); err == nil {
			err = waitErr
		}
		return data, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.github.com/"+endpoint, nil)
	if err != nil {
		return nil, err
	}
	client := &http.Client{CheckRedirect: func(request *http.Request, via []*http.Request) error {
		if len(via) > 3 || request.URL.Scheme != "https" || request.URL.Host != "codeload.github.com" {
			return errors.New("unexpected GitHub redirect")
		}
		return nil
	}}
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, errors.New("GitHub request failed")
	}
	return readMemoryGitHub(response.Body, limit)
}

func readMemoryGitHub(reader io.Reader, limit int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("GitHub response exceeds size limit")
	}
	return data, err
}
