package server

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// The browser may explore the filesystem of this server's OS user. Agent and
// guest requests retain their existing project boundary. The selected remote
// server resolves its own paths; no local path or project identity is changed.
type utilityBrowseKey struct{}

func (s *Server) utilityBrowseRoot(r *http.Request, project string) (*os.Root, error) {
	if r.URL.Query().Get("browse") != "filesystem" {
		return os.OpenRoot(project)
	}
	if r.Header.Get("X-Chiso-Origin") != "" || r.Header.Get("X-Chiso-Remote-Origin-Chat") != "" || (!humanBrowserRequest(r) && !s.remoteChatBridgeRequest(r)) {
		return nil, os.ErrPermission
	}
	*r = *r.WithContext(context.WithValue(r.Context(), utilityBrowseKey{}, project))
	// Writes remain descriptor-relative with their existing no-symlink guards.
	// Browser reads follow normal OS resolution and this server user's permissions.
	return os.OpenRoot(string(filepath.Separator))
}

func utilityFilesystemRelative(base, path string) (string, bool) {
	if strings.ContainsRune(path, 0) {
		return "", false
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(base, path)
	}
	path = filepath.Clean(path)
	rel, err := filepath.Rel(string(filepath.Separator), path)
	return rel, err == nil
}

func utilityDisplayPath(r *http.Request, path string) string {
	if _, browsing := r.Context().Value(utilityBrowseKey{}).(string); browsing {
		return filepath.Join(string(filepath.Separator), path)
	}
	return filepath.ToSlash(path)
}

// Reads follow normal OS symlinks for the authorized filesystem browser.
// Writes retain the pinned-directory/no-symlink safeguards.
func utilityReadOpen(r *http.Request, root *os.Root, path string) (*os.File, error) {
	if _, browsing := r.Context().Value(utilityBrowseKey{}).(string); browsing {
		return os.Open(filepath.Join(string(filepath.Separator), path))
	}
	return root.Open(path)
}

// A project may itself live below a hidden ancestor (for example managed
// projects under .local). Validate the entry, not those absolute ancestors.
func utilityWritablePath(r *http.Request, path string) bool {
	if r.URL.Query().Get("path") == "" {
		return false
	}
	if _, browsing := r.Context().Value(utilityBrowseKey{}).(string); browsing {
		return path != "." && filepath.IsLocal(path) && filepath.Clean(path) == path && !strings.HasPrefix(filepath.Base(path), ".")
	}
	return utilityMutationPath(path)
}

func utilityWritableTextPath(r *http.Request, path string) bool {
	kind, _ := publicationKindFor(path)
	return utilityWritablePath(r, path) && (kind == kindMarkdown || kind == kindText)
}
