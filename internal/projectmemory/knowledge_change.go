package projectmemory

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"time"
)

// KnowledgeChange describes a material commit and its provenance. It carries
// identifiers only, so Jobs can receive it without receiving private excerpts.
type KnowledgeChange struct {
	Type         string    `json:"type"`
	ProjectID    string    `json:"projectId"`
	Bundle       string    `json:"bundle"`
	Revision     uint64    `json:"revision"`
	At           time.Time `json:"at"`
	CauseType    string    `json:"causeType"`
	SourceID     string    `json:"sourceId,omitempty"`
	Documents    []string  `json:"documents,omitempty"`
	CauseID      string    `json:"causeId"`
	LensRevision uint64    `json:"lensRevision,omitempty"`
	JobOutput    bool      `json:"jobOutput,omitempty"`
}

func (change KnowledgeChange) ID() string {
	return fmt.Sprintf("%s:%s:%d", change.ProjectID, change.Bundle, change.Revision)
}

// KnowledgeChange reads commit metadata from an already published revision.
func (store Store) KnowledgeChange(project string, revision uint64) (*KnowledgeChange, error) {
	resolved, selected, err := store.resolve(project, store.knowledgeBundle(), revision)
	if err != nil {
		return nil, err
	}
	revision = selected
	directory, err := store.directory(project, resolved)
	if err != nil {
		return nil, err
	}
	archive, err := zip.OpenReader(revisionPath(directory, revision))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer archive.Close()
	if archive.Comment == "" {
		return nil, nil
	}
	var change KnowledgeChange
	if err := json.Unmarshal([]byte(archive.Comment), &change); err != nil {
		return nil, err
	}
	if change.Type != "knowledge.changed" || change.ProjectID != project ||
		change.Bundle != store.knowledgeBundle() || change.Revision != revision {
		return nil, errors.New("knowledge change does not match its stored revision")
	}
	return &change, nil
}

func (store Store) KnowledgeHead(project string) (uint64, error) {
	resolved, selected, err := store.resolve(project, store.knowledgeBundle(), 0)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if selected != 0 {
		return selected, nil
	}
	directory, err := store.directory(project, resolved)
	if err != nil {
		return 0, err
	}
	return latest(directory)
}
