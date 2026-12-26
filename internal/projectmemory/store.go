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
	root   string
	bundle string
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
func (store Store) rawHeads(scope string) (map[string]uint64, error) {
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

// Heads exposes only committed, connected content, never prepared revisions.
func (store Store) Heads(scope string) (map[string]uint64, error) {
	heads, err := store.rawHeads(scope)
	if err != nil {
		return nil, err
	}
	for id := range heads {
		if InternalBundle(id) {
			delete(heads, id)
		}
	}
	rows, _, err := store.Connections(scope)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		if row.Disconnected {
			delete(heads, row.ID)
		} else if row.Storage != "" {
			heads[row.ID] = row.Content
		}
	}
	return heads, nil
}

func (store Store) Read(project, bundle string, revision uint64) (*Bundle, uint64, error) {
	id, selected, err := store.resolve(project, bundle, revision)
	if err != nil {
		return nil, 0, err
	}
	return store.readRaw(project, id, selected)
}

// Read returns a snapshot and its revision. A zero revision selects the latest.
func (store Store) readRaw(project, bundle string, revision uint64) (*Bundle, uint64, error) {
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

func (store Store) saveRaw(project, bundle string, expected uint64, snapshot *Bundle, change *KnowledgeChange) (uint64, error) {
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
		change.Bundle = store.knowledgeBundle()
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
	if err := publishRevision(file.Name(), revisionPath(directory, revision)); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return 0, ErrConflict
		}
		return 0, err
	}
	return revision, nil
}

func (store Store) save(project, bundle string, expected uint64, snapshot *Bundle, change *KnowledgeChange) (uint64, error) {
	if InternalBundle(bundle) {
		return 0, errors.New("private knowledge content")
	}
	if !ReservedBundle(bundle) {
		row, err := store.Connection(project, bundle)
		if err != nil {
			return 0, err
		}
		if row != nil {
			if row.Disconnected {
				return 0, ErrConflict
			}
			if row.Storage != "" {
				if row.Content != expected {
					return 0, ErrConflict
				}
				updated, err := store.saveConnection(project, *row, row.Version, snapshot, change)
				return updated.Content, err
			}
		}
	}
	return store.saveRaw(project, bundle, expected, snapshot, change)
}

// ForBundle applies the existing learning and reviewed consolidation pipeline
// to one connected KB while its source archives remain immutable.
func (store Store) ForBundle(id string) Store { store.bundle = id; return store }
func (store Store) knowledgeBundle() string {
	if store.bundle != "" {
		return store.bundle
	}
	return LearnedBundle
}

// SaveKnowledge records causation inside the same immutable revision as the
// changed documents. Imports and exports do not carry this internal metadata.
func (store Store) SaveKnowledge(project string, expected uint64, snapshot *Bundle, change KnowledgeChange) (uint64, error) {
	current, head, err := store.Read(project, store.knowledgeBundle(), 0)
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
	return store.save(project, store.knowledgeBundle(), expected, snapshot, &change)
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
	return store.Disconnect(scope, bundle, expected)
}
