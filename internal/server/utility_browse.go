package server

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// The browser may explore the filesystem of this server's OS user. Agent and
// guest requests retain their existing project boundary. The selected remote
// server resolves its own paths; no local path or project identity is changed.
type utilityBrowseKey struct{}
type utilityBrowseScope struct{ project, root string }

func (s *Server) utilityBrowseRoot(r *http.Request, project string) (*os.Root, error) {
	if r.URL.Query().Get("browse") != "filesystem" {
		return os.OpenRoot(project)
	}
	if r.Header.Get("X-Chiso-Origin") != "" || r.Header.Get("X-Chiso-Remote-Origin-Chat") != "" || (!humanBrowserRequest(r) && !s.remoteChatBridgeRequest(r)) {
		return nil, os.ErrPermission
	}
	// Writes remain descriptor-relative with their existing no-symlink guards.
	// Browser reads follow normal OS resolution and this server user's permissions.
	anchor := string(filepath.Separator)
	root, err := os.OpenRoot(anchor)
	if errors.Is(err, os.ErrPermission) {
		readOnly := r.Method == http.MethodGet || r.Method == http.MethodHead
		// Android permits Termux to traverse / without listing it. Pin an
		// accessible ancestor instead of requiring a readable global root.
		path, ok := utilityFilesystemPath(project, r.URL.Query().Get("path"))
		if !ok {
			return nil, os.ErrInvalid
		}
		anchor = filepath.Dir(path)
		if readOnly {
			if info, e := os.Stat(path); e == nil && info.IsDir() {
				anchor = path
			}
		} else if to := r.URL.Query().Get("to"); to != "" {
			target, valid := utilityFilesystemPath(project, to)
			if !valid {
				return nil, os.ErrInvalid
			}
			for {
				rel, e := filepath.Rel(anchor, filepath.Dir(target))
				if e == nil && filepath.IsLocal(rel) {
					break
				}
				parent := filepath.Dir(anchor)
				if parent == anchor {
					break
				}
				anchor = parent
			}
		}
		root, err = os.OpenRoot(anchor)
		if err != nil && readOnly {
			// Let the actual read report a denied directory instead of
			// presenting an accessible registered project as missing.
			anchor = project
			root, err = os.OpenRoot(anchor)
		}
		if err == nil {
			for parent := filepath.Dir(anchor); parent != anchor; parent = filepath.Dir(anchor) {
				next, e := os.OpenRoot(parent)
				if e != nil {
					break
				}
				root.Close()
				root, anchor = next, parent
			}
		}
	}
	if err != nil {
		return nil, err
	}
	*r = *r.WithContext(context.WithValue(r.Context(), utilityBrowseKey{}, utilityBrowseScope{project, anchor}))
	return root, nil
}

func utilityFilesystemPath(base, path string) (string, bool) {
	if strings.ContainsRune(path, 0) {
		return "", false
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(base, path)
	}
	return filepath.Clean(path), true
}

func utilityFilesystemRelative(scope utilityBrowseScope, path string) (string, bool) {
	path, ok := utilityFilesystemPath(scope.project, path)
	if !ok {
		return "", false
	}
	rel, err := filepath.Rel(scope.root, path)
	return rel, err == nil
}

func utilityDisplayPath(r *http.Request, path string) string {
	if scope, browsing := r.Context().Value(utilityBrowseKey{}).(utilityBrowseScope); browsing {
		return filepath.Join(scope.root, path)
	}
	return filepath.ToSlash(path)
}

// Reads follow normal OS symlinks for the authorized filesystem browser.
// Writes retain the pinned-directory/no-symlink safeguards.
func utilityReadOpen(r *http.Request, root *os.Root, path string) (*os.File, error) {
	if scope, browsing := r.Context().Value(utilityBrowseKey{}).(utilityBrowseScope); browsing {
		return os.Open(filepath.Join(scope.root, path))
	}
	return root.Open(path)
}

func utilityReadRoot(r *http.Request, root *os.Root, path string) (*os.Root, error) {
	if scope, browsing := r.Context().Value(utilityBrowseKey{}).(utilityBrowseScope); browsing {
		return os.OpenRoot(filepath.Join(scope.root, path))
	}
	return root.OpenRoot(path)
}

// A project may itself live below a hidden ancestor (for example managed
// projects under .local). Validate the entry, not those absolute ancestors.
func utilityWritablePath(r *http.Request, path string) bool {
	if r.URL.Query().Get("path") == "" {
		return false
	}
	if _, browsing := r.Context().Value(utilityBrowseKey{}).(utilityBrowseScope); browsing {
		return path != "." && filepath.IsLocal(path) && filepath.Clean(path) == path && !strings.HasPrefix(filepath.Base(path), ".")
	}
	return utilityMutationPath(path)
}

func utilityWritableTextPath(r *http.Request, path string) bool {
	kind, _ := publicationKindFor(path)
	return utilityWritablePath(r, path) && (kind == kindMarkdown || kind == kindText)
}
