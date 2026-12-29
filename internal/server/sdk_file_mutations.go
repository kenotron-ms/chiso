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

func (s *Server) handleSDKUtilityMutation(w http.ResponseWriter, r *http.Request) {
	root := s.utilityWriteRoot(w, r)
	if root == nil {
		return
	}
	defer root.Close()
	source, ok := utilityRelative(r)
	if !ok || !utilityWritablePath(r, source) {
		http.Error(w, "Choose an entry inside the project", http.StatusBadRequest)
		return
	}
	var target string
	if r.Method != http.MethodDelete {
		target = r.URL.Query().Get("to")
		if target == "" {
			http.Error(w, "Choose a destination", http.StatusBadRequest)
			return
		}
		if scope, browsing := r.Context().Value(utilityBrowseKey{}).(utilityBrowseScope); browsing {
			var valid bool
			target, valid = utilityFilesystemRelative(scope, target)
			if !valid {
				http.Error(w, "Choose a valid destination", http.StatusBadRequest)
				return
			}
		}
		if !utilityWritablePath(r, target) || target == source || strings.HasPrefix(target, source+string(filepath.Separator)) {
			http.Error(w, "Choose a different destination inside the project", http.StatusBadRequest)
			return
		}
	}
	fromDir, err := markdownDirectory(root, filepath.Dir(source))
	if err != nil {
		http.Error(w, "Source folder unavailable", http.StatusNotFound)
		return
	}
	defer fromDir.Close()
	fromFD, name := int(fromDir.Fd()), filepath.Base(source)
	utilityMarkdownMu.Lock()
	defer utilityMarkdownMu.Unlock()
	var info unix.Stat_t
	if err = unix.Fstatat(fromFD, name, &info, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		http.Error(w, "Source entry unavailable", http.StatusNotFound)
		return
	}
	switch info.Mode & unix.S_IFMT {
	case unix.S_IFREG, unix.S_IFDIR:
	default:
		http.Error(w, "Choose a regular file or folder", http.StatusBadRequest)
		return
	}
	if r.Method == http.MethodDelete {
		err = removeUtilityEntry(r.Context(), fromFD, name)
	} else {
		toDir, dirErr := markdownDirectory(root, filepath.Dir(target))
		if dirErr != nil {
			http.Error(w, "Destination folder unavailable", http.StatusNotFound)
			return
		}
		defer toDir.Close()
		if r.Method == http.MethodPost {
			err = copyUtilityEntry(r.Context(), fromFD, name, int(toDir.Fd()), filepath.Base(target))
		} else {
			err = renameUtilityEntry(fromFD, name, int(toDir.Fd()), filepath.Base(target))
		}
	}
	if errors.Is(err, os.ErrExist) {
		http.Error(w, "An entry already exists at the destination", http.StatusConflict)
		return
	}
	if err != nil {
		message := "Could not move this entry"
		if r.Method == http.MethodPost {
			message = "Could not copy this entry. Choose regular files and folders without symbolic links."
		}
		if r.Method == http.MethodDelete {
			message = "Could not finish deleting this entry. Refresh to see what remains."
		}
		http.Error(w, message, http.StatusConflict)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func removeUtilityEntry(ctx context.Context, parent int, name string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := unix.Unlinkat(parent, name, 0); err == nil || (!errors.Is(err, unix.EISDIR) && !errors.Is(err, unix.EPERM)) {
		return err
	}
	fd, err := unix.Openat(parent, name, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	dir := os.NewFile(uintptr(fd), name)
	defer dir.Close()
	for {
		names, err := dir.Readdirnames(128)
		for _, child := range names {
			if childErr := removeUtilityEntry(ctx, fd, child); childErr != nil {
				return childErr
			}
		}
		if errors.Is(err, io.EOF) {
			return unix.Unlinkat(parent, name, unix.AT_REMOVEDIR)
		}
		if err != nil {
			return err
		}
	}
}

func copyUtilityEntry(ctx context.Context, fromDir int, from string, toDir int, to string) error {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return err
	}
	stage := ".chiso-copy-" + hex.EncodeToString(nonce[:])
	if err := unix.Mkdirat(toDir, stage, 0700); err != nil {
		return err
	}
	defer removeUtilityEntry(context.Background(), toDir, stage)
	fd, err := unix.Openat(toDir, stage, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(fd)
	if err := copyUtilityTree(ctx, fromDir, from, fd, "entry"); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return renameUtilityEntry(fd, "entry", toDir, to)
}

func copyUtilityTree(ctx context.Context, fromDir int, from string, toDir int, to string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	fd, err := unix.Openat(fromDir, from, unix.O_RDONLY|unix.O_NONBLOCK|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	source := os.NewFile(uintptr(fd), from)
	defer source.Close()
	info, err := source.Stat()
	if err != nil {
		return err
	}
	if info.IsDir() {
		if err := unix.Mkdirat(toDir, to, 0700); err != nil {
			return err
		}
		dest, err := unix.Openat(toDir, to, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
		if err != nil {
			return err
		}
		defer unix.Close(dest)
		for {
			names, err := source.Readdirnames(128)
			for _, name := range names {
				if name == ".git" || strings.HasPrefix(name, ".chiso-") {
					continue
				}
				if err := copyUtilityTree(ctx, fd, name, dest, name); err != nil {
					return err
				}
			}
			if errors.Is(err, io.EOF) {
				return unix.Fchmod(dest, uint32(info.Mode().Perm())|0700)
			}
			if err != nil {
				return err
			}
		}
	}
	if !info.Mode().IsRegular() {
		return os.ErrInvalid
	}
	destFD, err := unix.Openat(toDir, to, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_CLOEXEC, uint32(info.Mode().Perm()))
	if err != nil {
		return err
	}
	dest := os.NewFile(uintptr(destFD), to)
	buf := make([]byte, 64*1024)
	for err == nil {
		var n int
		n, err = source.Read(buf)
		if n > 0 {
			if _, writeErr := dest.Write(buf[:n]); writeErr != nil {
				err = writeErr
				break
			}
		}
		if ctx.Err() != nil {
			err = ctx.Err()
		}
	}
	closeErr := dest.Close()
	if errors.Is(err, io.EOF) {
		return closeErr
	}
	return err
}

func (s *Server) handleSDKUtilityTerminalDirectory(w http.ResponseWriter, r *http.Request) {
	root := s.utilityWriteRoot(w, r)
	if root == nil {
		return
	}
	defer root.Close()
	rel, ok := utilityRelative(r)
	if !ok || (rel != "." && !utilityWritablePath(r, rel)) {
		http.Error(w, "Choose a folder inside the project", http.StatusBadRequest)
		return
	}
	dir, err := markdownDirectory(root, rel)
	if err != nil {
		http.Error(w, "Folder unavailable", http.StatusNotFound)
		return
	}
	defer dir.Close()
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, http.StatusOK, map[string]string{"directory": filepath.Join(root.Name(), rel)})
}
