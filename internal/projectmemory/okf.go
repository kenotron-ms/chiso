// Package projectmemory stores project knowledge as portable OKF bundles.
package projectmemory

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v4"
)

// Document describes the frontmatter of a Markdown file. The original bytes
// are retained separately so exchange preserves unfamiliar keys and formatting.
type Document struct {
	Pinned     bool   `yaml:"pinned"`
	SourceKind string `yaml:"source_kind"`
	Type       string `yaml:"type"`
	Title      string `yaml:"title"`
	Version    string `yaml:"okf_version"`
}

func parseDocument(source []byte) (Document, error) {
	var document Document
	if !utf8.Valid(source) || bytes.ContainsRune(source, 0) {
		return document, errors.New("document must be UTF-8 text")
	}
	first, rest, _ := bytes.Cut(source, []byte("\n"))
	if string(bytes.TrimSuffix(first, []byte("\r"))) != "---" {
		return document, nil
	}
	var frontmatter bytes.Buffer
	for len(rest) > 0 {
		var line []byte
		line, rest, _ = bytes.Cut(rest, []byte("\n"))
		if string(bytes.TrimSuffix(line, []byte("\r"))) == "---" {
			decoder := yaml.NewDecoder(&frontmatter)
			var mapping yaml.Node
			if err := decoder.Decode(&mapping); err != nil {
				return document, fmt.Errorf("frontmatter: %w", err)
			}
			if len(mapping.Content) != 1 || mapping.Content[0].Kind != yaml.MappingNode {
				return document, errors.New("frontmatter must be a YAML mapping")
			}
			var extra yaml.Node
			if err := decoder.Decode(&extra); err != io.EOF {
				return document, errors.New("frontmatter must contain one YAML document")
			}
			return document, mapping.Decode(&document)
		}
		frontmatter.Write(line)
		frontmatter.WriteByte('\n')
	}
	return document, errors.New("unterminated frontmatter")
}

func validPath(name string) bool {
	if name == "." || !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00") {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") || strings.TrimRight(part, " .") != part {
			return false
		}
	}
	return true
}

func concept(name string, document Document) bool {
	base := path.Base(name)
	return strings.EqualFold(path.Ext(name), ".md") && base != "index.md" && base != "log.md" &&
		strings.TrimSpace(document.Type) != ""
}
