package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

const utilityUploadMaxBytes int64 = 100 << 20

// Stage the complete body in the pinned destination directory and publish it
// without replacing an existing name. Interrupted uploads never expose partial files.
func (s *Server) handleSDKUtilityUpload(w http.ResponseWriter, r *http.Request) {
	root := s.utilityWriteRoot(w, r)
	if root == nil {
		return
	}
	defer root.Close()
	rel, ok := utilityRelative(r)
	if !ok || !utilityWritablePath(r, rel) || strings.Contains(filepath.Base(rel), `\`) {
		http.Error(w, "Choose a valid upload path", http.StatusBadRequest)
		return
	}
	if r.ContentLength > utilityUploadMaxBytes {
		http.Error(w, "Files must be 100 MB or smaller", http.StatusRequestEntityTooLarge)
		return
	}
	dir, err := markdownDirectory(root, filepath.Dir(rel))
	if err != nil {
		http.Error(w, "Choose an existing folder without symbolic links", http.StatusBadRequest)
		return
	}
	defer dir.Close()
	var nonce [16]byte
	if _, err = rand.Read(nonce[:]); err != nil {
		http.Error(w, "Could not prepare upload", http.StatusInternalServerError)
		return
	}
	stage := ".chiso-upload-" + hex.EncodeToString(nonce[:])
	if err = unix.Mkdirat(int(dir.Fd()), stage, 0700); err != nil {
		http.Error(w, "Could not upload to this folder", http.StatusForbidden)
		return
	}
	defer removeUtilityEntry(context.Background(), int(dir.Fd()), stage)
	stageFD, err := unix.Openat(int(dir.Fd()), stage, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		http.Error(w, "Could not prepare upload", http.StatusInternalServerError)
		return
	}
	defer unix.Close(stageFD)
	// The private directory hides incomplete bytes while creation preserves
	// the destination's inherited permissions and the process umask.
	fd, err := unix.Openat(stageFD, "upload", unix.O_CREAT|unix.O_EXCL|unix.O_WRONLY|unix.O_CLOEXEC, 0644)
	if err != nil {
		http.Error(w, "Could not upload to this folder", http.StatusForbidden)
		return
	}
	file := os.NewFile(uintptr(fd), "upload")
	defer file.Close()
	r.Body = http.MaxBytesReader(w, r.Body, utilityUploadMaxBytes)
	_, err = io.Copy(file, r.Body)
	if err != nil {
		var sizeError *http.MaxBytesError
		if errors.As(err, &sizeError) {
			http.Error(w, "Files must be 100 MB or smaller", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "Upload interrupted; the file was not saved", http.StatusBadRequest)
		}
		return
	}
	if r.Context().Err() != nil {
		return
	}
	err = file.Sync()
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		if r.Context().Err() != nil {
			return
		}
		err = renameUtilityEntry(stageFD, "upload", int(dir.Fd()), filepath.Base(rel))
	}
	if errors.Is(err, os.ErrExist) {
		http.Error(w, "A file or folder with this name already exists", http.StatusConflict)
		return
	}
	if err != nil {
		http.Error(w, "Could not save the uploaded file", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusCreated)
}
