package server

import (
	"archive/zip"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

func serveUtilityFolderDownload(w http.ResponseWriter, r *http.Request, root *os.Root, rel string) {
	folder, err := utilityReadRoot(r, root, rel)
	if err != nil {
		http.Error(w, "Folder unavailable", http.StatusNotFound)
		return
	}
	defer folder.Close()
	archive, err := os.CreateTemp("", "chiso-files-*.zip")
	if err != nil {
		http.Error(w, "Could not prepare archive", http.StatusInternalServerError)
		return
	}
	defer os.Remove(archive.Name())
	defer archive.Close()
	writer := zip.NewWriter(archive)
	const maxBytes = 256 << 20
	var total int64
	var entries int
	err = fs.WalkDir(folder.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := r.Context().Err(); err != nil {
			return err
		}
		if path == "." {
			return nil
		}
		if strings.HasPrefix(entry.Name(), ".") {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !entry.IsDir() && !entry.Type().IsRegular() {
			return nil
		}
		entries++
		if entries > 10000 {
			return fmt.Errorf("folder has too many entries")
		}
		if entry.IsDir() {
			_, err := writer.Create(path + "/")
			return err
		}
		file, err := folder.OpenFile(filepath.FromSlash(path), os.O_RDONLY|unix.O_NONBLOCK|unix.O_NOFOLLOW, 0)
		if err != nil {
			return err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() {
			return fmt.Errorf("file unavailable")
		}
		if info.Size() > maxBytes-total {
			return fmt.Errorf("archive exceeds 256 MiB")
		}
		dest, err := writer.Create(path)
		if err != nil {
			return err
		}
		n, err := io.Copy(dest, io.LimitReader(file, maxBytes-total+1))
		total += n
		if total > maxBytes {
			return fmt.Errorf("archive exceeds 256 MiB")
		}
		return err
	})
	closeErr := writer.Close()
	if err != nil || closeErr != nil {
		http.Error(w, "Folder could not be archived. Downloads are limited to 10,000 entries and 256 MiB.", http.StatusUnprocessableEntity)
		return
	}
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		http.Error(w, "Archive unavailable", http.StatusInternalServerError)
		return
	}
	name := filepath.Base(rel)
	if rel == "." {
		name = "files"
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", "attachment; filename=\""+safeAttachmentName(name)+".zip\"")
	http.ServeContent(w, r, "", time.Time{}, archive)
}
