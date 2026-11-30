package projectmemory

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"

	"go.yaml.in/yaml/v4"
)

// Archive produces the portable snapshot and its content address. The address
// covers the exact bytes that another instance must receive and verify.
func (bundle *Bundle) Archive() ([]byte, string, error) {
	var archive bytes.Buffer
	if err := bundle.WriteZIP(&archive); err != nil {
		return nil, "", err
	}
	data := archive.Bytes()
	return data, ArchiveDigest(data), nil
}

func ArchiveDigest(data []byte) string {
	return fmt.Sprintf("sha256:%x", sha256.Sum256(data))
}

func ValidArchiveDigest(digest string) bool {
	value, ok := strings.CutPrefix(digest, "sha256:")
	if !ok || len(value) != sha256.Size*2 || strings.ToLower(value) != value {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

// ReadPinnedArchive checks the receipt before interpreting any archive entry.
func ReadPinnedArchive(data []byte, digest string) (*Bundle, error) {
	if len(data) > MaxZIPBytes || ArchiveDigest(data) != digest {
		return nil, fmt.Errorf("archive does not match the expected digest")
	}
	return ReadZIP(bytes.NewReader(data), int64(len(data)))
}

// SelectPages builds an export with a fresh index. It deliberately omits the
// original index, activity log and attachments, which may describe private
// pages or contain material outside the selection.
func (bundle *Bundle) SelectPages(paths []string) (*Bundle, error) {
	if len(paths) == 0 || len(paths) >= maxBundleFiles {
		return nil, fmt.Errorf("select at least one page within the bundle file limit")
	}
	selected := append([]string(nil), paths...)
	sort.Strings(selected)
	export := newBundle()
	for _, name := range selected {
		document, ok := bundle.Page(name)
		if !ok {
			return nil, fmt.Errorf("unknown page %q", name)
		}
		if _, exists := export.files[name]; exists {
			return nil, fmt.Errorf("duplicate page %q", name)
		}
		data, err := portablePage(bundle.files[name], document)
		if err != nil {
			return nil, fmt.Errorf("prepare %s: %w", name, err)
		}
		if err := putCaptureFile(export, name, data); err != nil {
			return nil, err
		}
	}
	var index strings.Builder
	fmt.Fprintf(&index, "---\ntitle: Shared knowledge\nokf_version: %q\n---\n\n# Shared knowledge\n", bundle.index.Version)
	data := []byte(index.String())
	if export.size+len(data) > maxBundleBytes {
		return nil, fmt.Errorf("selected bundle exceeds size limit")
	}
	export.files["index.md"] = data
	export.size += len(data)
	export.index = Document{Title: "Shared knowledge", Version: bundle.index.Version}
	return export.finish()
}

// portablePage preserves selected prose and public OKF fields while omitting
// arbitrary frontmatter and the capture pipeline's internal evidence IDs.
func portablePage(source []byte, document Document) ([]byte, error) {
	_, rest, _ := strings.Cut(string(source), "\n")
	for {
		line, next, more := strings.Cut(rest, "\n")
		if strings.TrimSuffix(line, "\r") == "---" {
			rest = next
			break
		}
		if !more {
			return nil, fmt.Errorf("missing page frontmatter delimiter")
		}
		rest = next
	}
	fields, err := yaml.Marshal(map[string]string{"type": document.Type, "title": document.Title})
	if err != nil {
		return nil, err
	}
	var portable strings.Builder
	fmt.Fprintf(&portable, "---\n%s---\n", fields)
	for _, line := range strings.SplitAfter(rest, "\n") {
		if !strings.HasPrefix(line, "Source events: `") {
			portable.WriteString(line)
		}
	}
	return []byte(portable.String()), nil
}
