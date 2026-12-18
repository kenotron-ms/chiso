package projectmemory

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"reflect"
	"strings"
	"time"
)

const connectionsBundle = "kb-connections"
const contentPrefix = "kb-content-"

// Connection separates project membership from the immutable source snapshot.
// Content is prepared first; publishing this record makes its revision visible.
type Connection struct {
	EmptySource  bool      `json:"emptySource,omitempty"`
	SourceChat   string    `json:"sourceChat,omitempty"`
	Paused       bool      `json:"paused,omitempty"`
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Kind         string    `json:"kind"`
	Location     string    `json:"location"`
	Ref          string    `json:"ref,omitempty"`
	Folder       string    `json:"folder,omitempty"`
	ResolvedRef  string    `json:"resolvedRef,omitempty"`
	Lens         LensSpec  `json:"lens"`
	Version      uint64    `json:"version"`
	Content      uint64    `json:"contentRevision"`
	Start        uint64    `json:"generationStart,omitempty"`
	Storage      string    `json:"storage,omitempty"`
	Disconnected bool      `json:"disconnected,omitempty"`
	Request      string    `json:"requestId,omitempty"`
	RequestHash  string    `json:"requestHash,omitempty"`
	UpdatedAt    time.Time `json:"updatedAt"`
	ObservedAt   time.Time `json:"observedAt"`
	Indexing     bool      `json:"indexing,omitempty"`
}

func (row Connection) ImportSource() CaptureSource {
	lensData, _ := json.Marshal(row.Lens)
	lensHash := sha256.Sum256(lensData)
	return CaptureSource{Kind: "kb-source", ID: row.ID, TargetBundle: row.ID, SourceVersion: row.Version, CompletionID: fmt.Sprintf("import:%d:%x", row.Start, lensHash[:8]), ObservedAt: row.ObservedAt}
}

// SourceIndexed checks the immutable archive directory without inflating pages.
func (store Store) SourceIndexed(scope string, row Connection) (bool, error) {
	if row.EmptySource || row.SourceChat != "" || row.Storage == "" || row.ObservedAt.IsZero() {
		return true, nil
	}
	directory, err := store.directory(scope, row.Storage)
	if err != nil {
		return false, err
	}
	archive, err := zip.OpenReader(revisionPath(directory, row.Content))
	if err != nil {
		return false, err
	}
	defer archive.Close()
	receipt := learningReceipt(row.ImportSource())
	for _, file := range archive.File {
		if file.Name == receipt {
			return true, nil
		}
	}
	return false, nil
}

func InternalBundle(id string) bool { return strings.HasPrefix(id, contentPrefix) }

func (store Store) Connections(scope string) ([]Connection, uint64, error) {
	b, revision, err := store.readRaw(scope, connectionsBundle, 0)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	var rows []Connection
	if json.Unmarshal(b.files["connections.md"], &rows) != nil || len(rows) > 256 {
		return nil, 0, errors.New("invalid knowledge connections")
	}
	seen := map[string]bool{}
	for _, row := range rows {
		if !ValidIdentity(row.ID) || ReservedBundle(row.ID) || InternalBundle(row.ID) || seen[row.ID] ||
			row.Storage != "" && row.Storage != contentPrefix+row.ID {
			return nil, 0, errors.New("invalid knowledge connection identity")
		}
		seen[row.ID] = true
	}
	return rows, revision, nil
}

func (store Store) writeConnections(scope string, expected uint64, rows []Connection) error {
	data, err := json.Marshal(rows)
	if err != nil || len(rows) > 256 {
		return errors.New("too many knowledge connections")
	}
	b := newBundle()
	if err := putCaptureFile(b, "index.md", []byte("---\nokf_version: '0.3'\ntitle: Knowledge connections\n---\n")); err != nil {
		return err
	}
	if err := putCaptureFile(b, "connections.md", data); err != nil {
		return err
	}
	_, err = store.saveRaw(scope, connectionsBundle, expected, b, nil)
	return err
}

func (store Store) Connection(scope, id string) (*Connection, error) {
	rows, _, err := store.Connections(scope)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		if row.ID == id {
			return &row, nil
		}
	}
	return nil, nil
}

// Callers serialize writes and check the public connection version. A failed
// catalog publication leaves only an unreachable prepared content revision.
func (store Store) SaveConnection(scope string, next Connection, expected uint64, snapshot *Bundle) (Connection, error) {
	return store.saveConnection(scope, next, expected, snapshot, nil)
}

func (store Store) saveConnection(scope string, next Connection, expected uint64, snapshot *Bundle, change *KnowledgeChange) (Connection, error) {
	rows, head, err := store.Connections(scope)
	if err != nil {
		return next, err
	}
	index := -1
	var prior Connection
	for i, row := range rows {
		if row.ID == next.ID {
			index, prior = i, row
			break
		}
	}
	if index < 0 && snapshot == nil && expected > 0 {
		_, rev, readErr := store.readRaw(scope, next.ID, 0)
		if readErr != nil {
			return next, readErr
		}
		if rev != expected {
			return next, ErrConflict
		}
		prior.Version = expected
	}
	if index < 0 && snapshot != nil {
		if _, _, readErr := store.readRaw(scope, next.ID, 0); !errors.Is(readErr, fs.ErrNotExist) {
			if readErr != nil {
				return next, readErr
			}
			return next, ErrConflict
		}
	}
	if prior.Version != expected || prior.Disconnected || !ValidIdentity(next.ID) || ReservedBundle(next.ID) || InternalBundle(next.ID) {
		return next, ErrConflict
	}
	if next.Name == "" || len(next.Name) > 120 || next.Lens.Validate() != nil {
		return next, errors.New("invalid knowledge base name or lens")
	}
	if snapshot == nil && index < 0 {
		_, revision, readErr := store.readRaw(scope, next.ID, 0)
		if readErr != nil {
			return next, readErr
		}
		prior.Content = revision
	}
	if index >= 0 {
		next.SourceChat = prior.SourceChat
		next.EmptySource = prior.EmptySource
	}
	next.Storage, next.Content, next.Start = prior.Storage, prior.Content, prior.Start
	if snapshot != nil {
		next.Storage = contentPrefix + next.ID
		dir, _ := store.directory(scope, next.Storage)
		rawHead, err := latest(dir)
		if err != nil {
			return next, err
		}
		next.Content, err = store.saveRaw(scope, next.Storage, rawHead, snapshot, change)
		if err != nil {
			return next, err
		}
		if index < 0 || prior.Location != next.Location || prior.Kind != next.Kind || prior.Ref != next.Ref || prior.Folder != next.Folder {
			next.Start = next.Content
			next.EmptySource = len(snapshot.pages) == 0
		}
	}
	next.Version, next.UpdatedAt = expected+1, time.Now().UTC()
	next.ObservedAt = prior.ObservedAt
	if change == nil && store.bundle == "" && (snapshot != nil || prior.Paused != next.Paused || !reflect.DeepEqual(prior.Lens, next.Lens)) {
		next.ObservedAt = next.UpdatedAt
	}
	if change != nil || store.bundle != "" {
		next.Version = expected
	}
	if index < 0 {
		rows = append(rows, next)
	} else {
		rows[index] = next
	}
	return next, store.writeConnections(scope, head, rows)
}

func (store Store) Disconnect(scope, id string, expected uint64) error {
	rows, head, err := store.Connections(scope)
	if err != nil {
		return err
	}
	for i := range rows {
		if rows[i].ID != id {
			continue
		}
		if rows[i].Version != expected || rows[i].Disconnected {
			return ErrConflict
		}
		rows[i].Disconnected = true
		rows[i].Version++
		rows[i].UpdatedAt = time.Now().UTC()
		return store.writeConnections(scope, head, rows)
	}
	// Old bundles are detached by adding a tombstone, retaining every archive.
	_, revision, err := store.readRaw(scope, id, 0)
	if err != nil {
		return err
	}
	if revision != expected {
		return ErrConflict
	}
	rows = append(rows, Connection{ID: id, Content: revision, Version: expected + 1, Disconnected: true, UpdatedAt: time.Now().UTC()})
	return store.writeConnections(scope, head, rows)
}

func (store Store) resolve(scope, id string, revision uint64) (string, uint64, error) {
	if InternalBundle(id) {
		return "", 0, fs.ErrNotExist
	}
	if ReservedBundle(id) {
		return id, revision, nil
	}
	row, err := store.Connection(scope, id)
	if err != nil {
		return "", 0, err
	}
	if row == nil {
		return id, revision, nil
	}
	if row.Disconnected {
		return "", 0, fs.ErrNotExist
	}
	if row.Storage == "" {
		return id, revision, nil
	}
	if revision == 0 {
		revision = row.Content
	}
	if revision < row.Start || revision > row.Content {
		return "", 0, fs.ErrNotExist
	}
	return row.Storage, revision, nil
}
