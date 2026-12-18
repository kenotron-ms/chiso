package projectmemory

import (
	"archive/zip"
	"fmt"
	"io"
	"io/fs"
	"path"
	"sort"
	"strings"
)

const (
	// MaxZIPBytes bounds the compressed input as well as the archive metadata.
	MaxZIPBytes    = maxBundleBytes + (4 << 20)
	maxBundleFiles = 4096
	maxBundleBytes = 32 << 20
)

// Bundle is an in-memory snapshot rooted at index.md. Paths are bundle-relative.
type Bundle struct {
	index Document
	files map[string][]byte
	pages map[string]Document
	size  int
}

func newBundle() *Bundle {
	return &Bundle{files: make(map[string][]byte), pages: make(map[string]Document)}
}

// ReadFolder reads a bundle from a caller-owned filesystem rooted at the bundle.
// Symbolic links and executable files are rejected.
func ReadFolder(root fs.FS) (*Bundle, error) {
	return readFolder(root, false, "")
}

// ReadSourceFolder snapshots the Markdown and passive assets in a selected
// OKF folder. Ordinary project files can coexist with the documents.
func ReadSourceFolder(root fs.FS) (*Bundle, error) {
	return readFolder(root, true, "")
}

func readFolder(root fs.FS, sourceOnly bool, localTitle string) (*Bundle, error) {
	bundle := newBundle()
	err := fs.WalkDir(root, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || name == "." {
			return err
		}
		if strings.HasPrefix(entry.Name(), ".") {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if sourceOnly && !entry.IsDir() && !SourceFile(name) {
			return nil
		}
		if !validPath(name) {
			return fmt.Errorf("invalid bundle path %q", name)
		}
		if entry.IsDir() {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		return bundle.readFile(name, info.Mode(), func() (io.ReadCloser, error) {
			return root.Open(name)
		})
	})
	if err != nil {
		return nil, err
	}
	if localTitle != "" {
		if err := bundle.completeLocalFolder(localTitle); err != nil {
			return nil, err
		}
	}
	return bundle.finish()
}

// ReadZIP reads an archive whose index.md sits at the archive root.
func ReadZIP(source io.ReaderAt, size int64) (*Bundle, error) {
	if size < 0 || size > MaxZIPBytes {
		return nil, fmt.Errorf("archive exceeds size limit")
	}
	archive, err := zip.NewReader(source, size)
	if err != nil {
		return nil, err
	}
	if len(archive.File) > maxBundleFiles {
		return nil, fmt.Errorf("archive exceeds file limit")
	}
	bundle := newBundle()
	for _, file := range archive.File {
		name := strings.TrimSuffix(file.Name, "/")
		if !validPath(name) {
			return nil, fmt.Errorf("invalid archive path %q", file.Name)
		}
		if file.Mode().IsDir() {
			continue
		}
		if err := bundle.readFile(name, file.Mode(), file.Open); err != nil {
			return nil, err
		}
	}
	return bundle.finish()
}

// SourceFile reports whether a visible path is a supported snapshot file.
func SourceFile(name string) bool {
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") {
			return false
		}
	}
	return supportedBundleFile(name)
}

func supportedBundleFile(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".md", ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return true
	default:
		return false
	}
}

func (bundle *Bundle) readFile(name string, mode fs.FileMode, open func() (io.ReadCloser, error)) error {
	if !mode.IsRegular() || mode.Perm()&0111 != 0 {
		return fmt.Errorf("bundle entry %q is not a regular non-executable file", name)
	}
	// The store accepts Markdown and passive raster assets. Other attachments
	// can contain active code and do not enter project storage.
	if !supportedBundleFile(name) {
		return fmt.Errorf("unsupported bundle file %q", name)
	}
	if _, exists := bundle.files[name]; exists {
		return fmt.Errorf("duplicate bundle entry %q", name)
	}
	if len(bundle.files) >= maxBundleFiles {
		return fmt.Errorf("bundle exceeds file limit")
	}
	file, err := open()
	if err != nil {
		return err
	}
	defer file.Close()
	remaining := maxBundleBytes - bundle.size
	data, err := io.ReadAll(io.LimitReader(file, int64(remaining)+1))
	if err != nil {
		return err
	}
	if len(data) > remaining {
		return fmt.Errorf("bundle exceeds size limit")
	}
	if strings.EqualFold(path.Ext(name), ".md") {
		document, err := parseDocument(data)
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		if name == "index.md" {
			bundle.index = document
		}
		if concept(name, document) {
			bundle.pages[name] = document
		}
	}
	bundle.files[name] = data
	bundle.size += len(data)
	return nil
}

func (bundle *Bundle) finish() (*Bundle, error) {
	switch bundle.index.Version {
	case "0.1", "0.2", "0.3":
		return bundle, nil
	default:
		return nil, fmt.Errorf("index.md must declare a supported okf_version; got %q", bundle.index.Version)
	}
}

// Index returns the metadata recorded in the root index.
func (bundle *Bundle) Index() Document { return bundle.index }

// SourceTitle uses the OKF title or the first top-level Markdown heading.
func (bundle *Bundle) SourceTitle() string {
	if bundle.index.Title != "" {
		return bundle.index.Title
	}
	for line := range strings.SplitSeq(string(bundle.files["index.md"]), "\n") {
		if title, ok := strings.CutPrefix(line, "# "); ok {
			return strings.TrimSpace(title)
		}
	}
	return ""
}

// Page returns concept metadata for an exact path inside the bundle.
func (bundle *Bundle) Page(name string) (Document, bool) {
	document, exists := bundle.pages[name]
	return document, exists
}

// WriteFiles exports an independent snapshot to a caller-provided destination.
// The writer receives validated paths and may retain or modify its byte slices.
func (bundle *Bundle) WriteFiles(write func(string, []byte) error) error {
	names := make([]string, 0, len(bundle.files))
	for name := range bundle.files {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if err := write(name, append([]byte(nil), bundle.files[name]...)); err != nil {
			return err
		}
	}
	return nil
}

// WriteZIP writes the snapshot as a portable archive.
func (bundle *Bundle) WriteZIP(destination io.Writer) error {
	return bundle.writeZIP(destination, "")
}

func (bundle *Bundle) writeZIP(destination io.Writer, comment string) error {
	archive := zip.NewWriter(destination)
	if err := archive.SetComment(comment); err != nil {
		return err
	}
	err := bundle.WriteFiles(func(name string, data []byte) error {
		entry, err := archive.Create(name)
		if err != nil {
			return err
		}
		_, err = entry.Write(data)
		return err
	})
	if err != nil {
		return err
	}
	return archive.Close()
}
