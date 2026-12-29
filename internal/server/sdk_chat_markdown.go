package server

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"golang.org/x/sys/unix"
)

var utilityMarkdownMu sync.Mutex

func markdownRevision(content []byte) string {
	digest := sha256.Sum256(content)
	return hex.EncodeToString(digest[:])
}

func utilityMutationPath(rel string) bool {
	if rel == "." || !filepath.IsLocal(rel) || filepath.Clean(rel) != rel {
		return false
	}
	for _, component := range strings.Split(rel, string(filepath.Separator)) {
		if strings.HasPrefix(component, ".") {
			return false
		}
	}
	return true
}

func utilityTextWritePath(rel string) bool {
	kind, _ := publicationKindFor(rel)
	return utilityMutationPath(rel) && (kind == kindMarkdown || kind == kindText)
}

func (s *Server) utilityWriteRoot(w http.ResponseWriter, r *http.Request) *os.Root {
	if r.Header.Get("X-Chiso-Origin") != "" || r.Header.Get("X-Chiso-Remote-Origin-Chat") != "" || !humanBrowserRequest(r) {
		http.Error(w, "File editing requires an authorized browser", http.StatusForbidden)
		return nil
	}
	if strings.HasPrefix(r.URL.Path, "/api/terminal/") {
		root, _, _ := s.terminalHomeRoot(w, r)
		return root
	}
	resolveRoot := s.sdkUtilityRoot
	if strings.HasPrefix(r.URL.Path, "/api/sdk-projects/") {
		resolveRoot = s.sdkProjectUtilityRoot
	}
	root, _, ok := resolveRoot(r)
	if !ok {
		http.Error(w, "Project folder unavailable", http.StatusNotFound)
		return nil
	}
	return root
}

func (s *Server) handleSDKUtilityMarkdown(w http.ResponseWriter, r *http.Request) {
	root := s.utilityWriteRoot(w, r)
	if root != nil {
		defer root.Close()
		serveUtilityMarkdown(w, r, root)
	}
}

func (s *Server) handleSDKUtilityCreate(w http.ResponseWriter, r *http.Request) {
	root := s.utilityWriteRoot(w, r)
	if root == nil {
		return
	}
	defer root.Close()
	rel, ok := utilityRelative(r)
	kind := r.URL.Query().Get("kind")
	if !ok || !utilityWritablePath(r, rel) || (kind != "file" && kind != "folder") {
		http.Error(w, "Choose a valid path inside the project", http.StatusBadRequest)
		return
	}
	dir, err := markdownDirectory(root, filepath.Dir(rel))
	if err != nil {
		http.Error(w, "Choose an existing project folder without symbolic links", http.StatusBadRequest)
		return
	}
	defer dir.Close()
	name, fd := filepath.Base(rel), int(dir.Fd())
	if kind == "folder" {
		err = unix.Mkdirat(fd, name, 0755)
	} else {
		var created int
		created, err = unix.Openat(fd, name, unix.O_CREAT|unix.O_EXCL|unix.O_WRONLY|unix.O_CLOEXEC, 0644)
		if err == nil {
			_ = unix.Close(created)
		}
	}
	if errors.Is(err, os.ErrExist) {
		http.Error(w, "This name already exists", http.StatusConflict)
		return
	}
	if err != nil {
		http.Error(w, "Could not create an entry in this folder", http.StatusForbidden)
		return
	}
	w.WriteHeader(http.StatusCreated)
}

func serveUtilityMarkdown(w http.ResponseWriter, r *http.Request, root *os.Root) {
	rel, ok := utilityRelative(r)
	if !ok || !utilityWritableTextPath(r, rel) {
		http.Error(w, "Choose a supported text path inside the project", http.StatusBadRequest)
		return
	}
	var req struct {
		Text *string `json:"text"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 6*publicationMaxBytes+1024))
	if decoder.Decode(&req) != nil || decoder.Decode(new(json.RawMessage)) != io.EOF || req.Text == nil {
		http.Error(w, "Invalid text file request", http.StatusBadRequest)
		return
	}
	data := []byte(*req.Text)
	if len(data) > publicationMaxBytes || !isProbablyUTF8Text(data) {
		http.Error(w, "File contents must be UTF-8 text up to 8 MB", http.StatusBadRequest)
		return
	}

	// Pin the directory and refuse symlinks in every component. The final
	// operation uses the same directory descriptor as the temporary file.
	dir, err := markdownDirectory(root, filepath.Dir(rel))
	if err != nil {
		http.Error(w, "Choose an existing project folder without symbolic links", http.StatusBadRequest)
		return
	}
	defer dir.Close()
	name := filepath.Base(rel)
	fd := int(dir.Fd())
	creating := r.Method == http.MethodPost
	expected := r.Header.Get("If-Match")
	if !creating && expected == "" {
		http.Error(w, "Open the latest file before editing", http.StatusPreconditionRequired)
		return
	}

	utilityMarkdownMu.Lock()
	defer utilityMarkdownMu.Unlock()
	mode := uint32(0644)
	var original os.FileInfo
	if !creating {
		var revision string
		original, revision, err = readMarkdownRevision(fd, name)
		if err != nil || expected != revision {
			http.Error(w, "The file changed or is unavailable. Keep your draft and reopen the latest file.", http.StatusConflict)
			return
		}
		mode = uint32(original.Mode().Perm())
	}

	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		http.Error(w, "Could not prepare file save", http.StatusInternalServerError)
		return
	}
	temp := ".chiso-markdown-" + hex.EncodeToString(nonce[:])
	tempFD, err := unix.Openat(fd, temp, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_CLOEXEC, mode)
	if err != nil {
		http.Error(w, "Could not create a file in this folder", http.StatusForbidden)
		return
	}
	defer unix.Unlinkat(fd, temp, 0)
	file := os.NewFile(uintptr(tempFD), temp)
	if !creating {
		err = file.Chmod(os.FileMode(mode))
	}
	if err == nil {
		_, err = file.Write(data)
	}
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		http.Error(w, "Could not write the file. Your draft can be retried.", http.StatusInternalServerError)
		return
	}
	if creating {
		err = renameUtilityEntry(fd, temp, fd, name)
		if errors.Is(err, errors.ErrUnsupported) || errors.Is(err, unix.ENOSYS) {
			err = unix.Linkat(fd, temp, fd, name, 0)
		}
		if errors.Is(err, os.ErrExist) {
			http.Error(w, "A file with this name already exists", http.StatusConflict)
			return
		}
	} else {
		latest, revision, readErr := readMarkdownRevision(fd, name)
		if readErr != nil || !os.SameFile(original, latest) || expected != revision {
			http.Error(w, "The file changed during save. Keep your draft and reopen the latest file.", http.StatusConflict)
			return
		}
		err = unix.Renameat(fd, temp, fd, name)
	}
	if err != nil {
		http.Error(w, "Could not publish the saved file", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeArtifactJSON(w, http.StatusOK, map[string]string{"revision": markdownRevision(data)})
}

func markdownDirectory(root *os.Root, path string) (*os.File, error) {
	dir, err := root.Open(".")
	if err != nil || path == "." {
		return dir, err
	}
	for _, part := range strings.Split(path, string(filepath.Separator)) {
		fd, openErr := unix.Openat(int(dir.Fd()), part, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
		dir.Close()
		if openErr != nil {
			return nil, openErr
		}
		dir = os.NewFile(uintptr(fd), part)
	}
	return dir, nil
}

func readMarkdownRevision(dir int, name string) (os.FileInfo, string, error) {
	fd, err := unix.Openat(dir, name, unix.O_RDWR|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, "", err
	}
	file := os.NewFile(uintptr(fd), name)
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, "", err
	}
	if !info.Mode().IsRegular() || info.Size() > publicationMaxBytes {
		return nil, "", os.ErrInvalid
	}
	content, err := io.ReadAll(io.LimitReader(file, publicationMaxBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(content) > publicationMaxBytes || !isProbablyUTF8Text(content) {
		return nil, "", os.ErrInvalid
	}
	return info, markdownRevision(content), nil
}
