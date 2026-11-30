package projectmemory

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

var ErrConflict = errors.New("memory bundle revision changed")

// Store keeps immutable ZIP snapshots in the application data directory.
// Callers authorize project access before using the store.
type Store struct {
	root string
}

func NewStore(root string) Store { return Store{root: root} }

// ValidIdentity accepts opaque IDs safe to use as storage path components.
func ValidIdentity(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}
	for _, char := range id {
		if !(char >= 'a' && char <= 'z' || char >= '0' && char <= '9' || char == '-') {
			return false
		}
	}
	return true
}

func (store Store) directory(project, bundle string) (string, error) {
	if !ValidIdentity(project) || !ValidIdentity(bundle) {
		return "", errors.New("invalid memory identity")
	}
	return filepath.Join(store.root, project, bundle), nil
}

func revisionPath(directory string, revision uint64) string {
	return filepath.Join(directory, fmt.Sprintf("%020d.zip", revision))
}

func latest(directory string) (uint64, error) {
	entries, err := os.ReadDir(directory)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	var revision uint64
	for _, entry := range entries {
		number, err := strconv.ParseUint(entry.Name()[:min(20, len(entry.Name()))], 10, 64)
		if err == nil && entry.Name() == filepath.Base(revisionPath(directory, number)) {
			revision = max(revision, number)
		}
	}
	return revision, nil
}

// Heads lists the current revision of each bundle in a scope.
func (store Store) Heads(scope string) (map[string]uint64, error) {
	if !ValidIdentity(scope) {
		return nil, errors.New("invalid memory scope")
	}
	heads := make(map[string]uint64)
	directory := filepath.Join(store.root, scope)
	entries, err := os.ReadDir(directory)
	if errors.Is(err, fs.ErrNotExist) {
		return heads, nil
	}
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		if !entry.IsDir() || !ValidIdentity(entry.Name()) {
			continue
		}
		revision, err := latest(filepath.Join(directory, entry.Name()))
		if err != nil {
			return nil, err
		}
		if revision > 0 {
			heads[entry.Name()] = revision
		}
	}
	return heads, nil
}

// Read returns a snapshot and its revision. A zero revision selects the latest.
func (store Store) Read(project, bundle string, revision uint64) (*Bundle, uint64, error) {
	directory, err := store.directory(project, bundle)
	if err != nil {
		return nil, 0, err
	}
	if revision == 0 {
		revision, err = latest(directory)
		if err != nil {
			return nil, 0, err
		}
	}
	file, err := os.Open(revisionPath(directory, revision))
	if err != nil {
		return nil, 0, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, 0, err
	}
	snapshot, err := ReadZIP(file, info.Size())
	return snapshot, revision, err
}

// Save publishes one immutable revision if the caller's expected head is current.
// Competing writers cannot replace one another's snapshots.
func (store Store) Save(project, bundle string, expected uint64, snapshot *Bundle) (uint64, error) {
	return store.save(project, bundle, expected, snapshot, nil)
}

func (store Store) save(project, bundle string, expected uint64, snapshot *Bundle, change *KnowledgeChange) (uint64, error) {
	directory, err := store.directory(project, bundle)
	if err != nil {
		return 0, err
	}
	if snapshot == nil {
		return 0, errors.New("missing bundle snapshot")
	}
	head, err := latest(directory)
	if err != nil {
		return 0, err
	}
	if head != expected || head == ^uint64(0) {
		return 0, ErrConflict
	}
	if err := os.MkdirAll(directory, 0700); err != nil {
		return 0, err
	}
	file, err := os.CreateTemp(directory, ".revision-*")
	if err != nil {
		return 0, err
	}
	defer os.Remove(file.Name())
	var comment string
	if change != nil {
		change.Type = "knowledge.changed"
		change.ProjectID = project
		change.Bundle = bundle
		change.Revision = head + 1
		change.At = time.Now().UTC()
		data, err := json.Marshal(change)
		if err != nil {
			return 0, err
		}
		comment = string(data)
	}
	writeErr := snapshot.writeZIP(file, comment)
	if writeErr == nil {
		writeErr = file.Sync()
	}
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return 0, err
	}
	revision := head + 1
	if err := os.Link(file.Name(), revisionPath(directory, revision)); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return 0, ErrConflict
		}
		return 0, err
	}
	return revision, nil
}

// SaveKnowledge records causation inside the same immutable revision as the
// changed documents. Imports and exports do not carry this internal metadata.
func (store Store) SaveKnowledge(project string, expected uint64, snapshot *Bundle, change KnowledgeChange) (uint64, error) {
	current, head, err := store.Read(project, LearnedBundle, 0)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return 0, err
	}
	if head != expected {
		return 0, ErrConflict
	}
	if snapshot == nil || change.CauseID == "" || change.CauseType == "" {
		return 0, errors.New("knowledge commit requires a snapshot and cause")
	}
	if current != nil && sameFiles(current, snapshot) {
		return head, nil
	}
	return store.save(project, LearnedBundle, expected, snapshot, &change)
}

func sameFiles(left, right *Bundle) bool {
	if len(left.files) != len(right.files) {
		return false
	}
	for name, data := range left.files {
		other, exists := right.files[name]
		if !exists || !bytes.Equal(data, other) {
			return false
		}
	}
	return true
}

// Remove uninstalls a bundle if its reviewed head is still current. The caller
// serializes removal with writes to the same store.
func (store Store) Remove(scope, bundle string, expected uint64) error {
	directory, err := store.directory(scope, bundle)
	if err != nil {
		return err
	}
	head, err := latest(directory)
	if err != nil {
		return err
	}
	if expected == 0 || head != expected {
		return ErrConflict
	}
	staging, err := os.MkdirTemp(filepath.Dir(directory), ".removed-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)
	return os.Rename(directory, filepath.Join(staging, "bundle"))
}
