package projectmemory

import (
	"archive/zip"
	"errors"
	"io"
	"sort"
	"strings"
	"unicode/utf8"
)

// IndexText is exact committed OKF reference text, possibly a bounded prefix.
type IndexText struct {
	Path      string
	Text      string
	Truncated bool
}

// ReadIndexes reads root-first index text without inflating concept pages or
// passive assets. Callers authorize the source before requesting a snapshot.
func (store Store) ReadIndexes(project, bundle string, requested uint64, maxFiles, maxBytes int) ([]IndexText, uint64, error) {
	if maxFiles < 1 || maxFiles > 64 || maxBytes < 1 || maxBytes > 256<<10 {
		return nil, 0, errors.New("invalid index read budget")
	}
	resolved, selected, err := store.resolve(project, bundle, requested)
	if err != nil {
		return nil, 0, err
	}
	bundle, requested = resolved, selected
	directory, err := store.directory(project, bundle)
	if err != nil {
		return nil, 0, err
	}
	revision := requested
	if revision == 0 {
		revision, err = latest(directory)
		if err != nil {
			return nil, 0, err
		}
	}
	archive, err := zip.OpenReader(revisionPath(directory, revision))
	if err != nil {
		return nil, 0, err
	}
	defer archive.Close()
	var candidates []*zip.File
	for _, file := range archive.File {
		if len(file.Name) > 512 || !validPath(file.Name) || file.FileInfo().IsDir() {
			continue
		}
		if file.Name == "index.md" || strings.HasSuffix(file.Name, "/index.md") {
			candidates = append(candidates, file)
		}
	}
	sort.Slice(candidates, func(i, j int) bool {
		if (candidates[i].Name == "index.md") != (candidates[j].Name == "index.md") {
			return candidates[i].Name == "index.md"
		}
		return candidates[i].Name < candidates[j].Name
	})
	var indexes []IndexText
	remaining := maxBytes
	for _, file := range candidates {
		if remaining == 0 || len(indexes) == maxFiles {
			break
		}
		reader, err := file.Open()
		if err != nil {
			return nil, 0, err
		}
		data, readErr := io.ReadAll(io.LimitReader(reader, int64(remaining)+1))
		closeErr := reader.Close()
		if err := errors.Join(readErr, closeErr); err != nil {
			return nil, 0, err
		}
		truncated := len(data) > remaining
		if truncated {
			data = data[:remaining]
		}
		for len(data) > 0 && !utf8.Valid(data) {
			data = data[:len(data)-1]
		}
		indexes = append(indexes, IndexText{Path: file.Name, Text: string(data), Truncated: truncated})
		remaining -= len(data)
	}
	return indexes, revision, nil
}
