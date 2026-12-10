package projectmemory

import (
	"bytes"
	"fmt"
	"io"
	"path"
	"sort"
	"strings"

	"go.yaml.in/yaml/v4"
)

// SourceSnapshot creates a browsable OKF index for ordinary Markdown sources.
// It only transforms the app-owned snapshot; caller-owned originals stay intact.
func SourceSnapshot(title string, files map[string][]byte) (*Bundle, error) {
	b := newBundle()
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	var links strings.Builder
	for _, original := range names {
		name, data := original, files[original]
		if !SourceFile(name) || name == "learning-state.md" || strings.HasPrefix(name, "learning-receipts/") {
			continue
		}
		if name == "index.md" {
			name = "source-index.md"
			for n := 2; ; n++ {
				if _, exists := files[name]; !exists {
					break
				}
				name = fmt.Sprintf("source-index-%d.md", n)
			}
		}
		if strings.EqualFold(path.Ext(name), ".md") {
			meta, _ := parseDocument(data)
			if meta.Title == "" {
				meta.Title = strings.TrimSuffix(path.Base(original), path.Ext(original))
			}
			header, err := yaml.Marshal(map[string]any{"title": meta.Title, "type": "source", "pinned": true})
			if err != nil {
				return nil, err
			}
			data = append(append(append([]byte("---\n"), header...), []byte("---\n\n")...), data...)
			fmt.Fprintf(&links, "- [%s](%s)\n", strings.ReplaceAll(meta.Title, "]", "\\]"), name)
		}
		if err := b.readFile(name, 0600, func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(data)), nil }); err != nil {
			return nil, err
		}
	}
	if links.Len() == 0 {
		return nil, fmt.Errorf("No Markdown pages were found in this source.")
	}
	header, err := yaml.Marshal(map[string]string{"okf_version": "0.3", "title": title})
	if err != nil {
		return nil, err
	}
	index := "---\n" + string(header) + "---\n# " + strings.ReplaceAll(title, "\n", " ") + "\n\n" + links.String()
	if err := putCaptureFile(b, "index.md", []byte(index)); err != nil {
		return nil, err
	}
	return b.finish()
}
