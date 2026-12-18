package projectmemory

import (
	"bytes"
	"fmt"
	"net/url"
	"os"
	"path"
	"regexp"
	"sort"
	"strings"

	"go.yaml.in/yaml/v4"
)

// LocalFolder prepares a portable snapshot. Only a missing root index is
// materialized on disk, and only when the caller commits the selection.
func LocalFolder(root *os.Root, title string) (*Bundle, error) {
	return readFolder(root.FS(), true, title)
}

func (b *Bundle) CreateIndex(root *os.Root) error {
	f, err := root.OpenFile("index.md", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return fmt.Errorf("Cannot create index.md: %w", err)
	}
	_, err = f.Write(b.files["index.md"])
	closeErr := f.Close()
	if err != nil {
		return err
	}
	return closeErr
}

// Add absent frontmatter fields to the snapshot without reserializing user YAML.
func addFields(data []byte, fields map[string]string) ([]byte, error) {
	header, err := yaml.Marshal(fields)
	if err != nil {
		return nil, err
	}
	if bytes.HasPrefix(data, []byte("---\n")) || bytes.HasPrefix(data, []byte("---\r\n")) {
		_, data, _ = bytes.Cut(data, []byte("\n"))
	} else {
		header = append(header, []byte("---\n\n")...)
	}
	return append(append([]byte("---\n"), header...), data...), nil
}

var indexLink = regexp.MustCompile(`\]\(([^)\n]+)\)`)

func (b *Bundle) completeLocalFolder(title string) error {
	var names []string
	for name, data := range b.files {
		if !strings.EqualFold(path.Ext(name), ".md") || path.Base(name) == "index.md" || path.Base(name) == "log.md" || name == "learning-state.md" || strings.HasPrefix(name, "learning-receipts/") {
			continue
		}
		names = append(names, name)
		if _, ok := b.pages[name]; ok {
			continue
		}
		doc, err := parseDocument(data)
		if err != nil {
			return err
		}
		fields := map[string]string{"type": "source"}
		if doc.Title == "" {
			fields["title"] = strings.TrimSuffix(path.Base(name), path.Ext(name))
		}
		updated, err := addFields(data, fields)
		if err != nil {
			return err
		}
		if err = replaceLearningFile(b, name, updated); err != nil {
			return err
		}
	}
	index, exists := b.files["index.md"]
	fields := map[string]string{}
	if b.index.Version == "" {
		fields["okf_version"] = "0.3"
	}
	if b.index.Title == "" && b.index.Version == "" {
		fields["title"] = title
	}
	var body strings.Builder
	body.Write(index)
	if !exists || len(bytes.TrimSpace(index)) == 0 {
		fmt.Fprintf(&body, "# %s\n", strings.Join(strings.Fields(title), " "))
	}
	linked := map[string]bool{}
	for _, m := range indexLink.FindAllSubmatch(index, -1) {
		target := strings.TrimPrefix(string(m[1]), "./")
		if decoded, err := url.PathUnescape(target); err == nil {
			linked[decoded] = true
		}
	}
	sort.Strings(names)
	for _, name := range names {
		label := b.pages[name].Title
		if label == "" {
			label = strings.TrimSuffix(name, path.Ext(name))
		}
		label = strings.NewReplacer("\\", "\\\\", "[", "\\[", "]", "\\]", "<", "&lt;", ">", "&gt;").Replace(strings.Join(strings.Fields(label), " "))
		link := (&url.URL{Path: name}).EscapedPath()
		link = strings.NewReplacer("(", "%28", ")", "%29").Replace(link)
		if linked[name] {
			continue
		}
		fmt.Fprintf(&body, "\n- [%s](%s)", label, link)
	}
	if len(fields) == 0 && body.Len() == len(index) {
		return nil
	}
	body.WriteByte('\n')
	if len(fields) == 0 {
		return replaceLearningFile(b, "index.md", []byte(body.String()))
	}
	updated, err := addFields([]byte(body.String()), fields)
	if err != nil {
		return err
	}
	return replaceLearningFile(b, "index.md", updated)
}
