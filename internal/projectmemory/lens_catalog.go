package projectmemory

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"testing/fstest"
)

const lensCatalogBundle = "kb-lenses"

type SavedLens struct {
	ExpectedRevision uint64   `json:"expectedRevision"`
	ClientRef        string   `json:"clientRef"`
	Spec             LensSpec `json:"spec"`
	Version          uint64   `json:"version"`
}

func (store Store) ReadLensCatalog(project string) ([]SavedLens, uint64, error) {
	bundle, revision, err := store.Read(project, lensCatalogBundle, 0)
	if errors.Is(err, fs.ErrNotExist) {
		return []SavedLens{}, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	lenses := []SavedLens{}
	err = bundle.WriteFiles(func(name string, data []byte) error {
		if name == "definitions.md" {
			return json.Unmarshal(data, &lenses)
		}
		return nil
	})
	return lenses, revision, err
}

// SaveLensDefinition versions KB-owned configuration without enabling capture,
// changing its processor or changing the active lens.
func (store Store) SaveLensDefinition(project string, expected uint64, clientRef string, spec LensSpec) (SavedLens, uint64, error) {
	if err := spec.Validate(); err != nil {
		return SavedLens{}, 0, err
	}
	if !ValidIdentity(clientRef) || len(clientRef) > 120 {
		return SavedLens{}, 0, errors.New("a bounded client reference is required")
	}
	// Reconcile a lost acknowledgement against the immutable successor archive.
	if previous, _, readErr := store.Read(project, lensCatalogBundle, expected+1); readErr == nil {
		var records []SavedLens
		_ = previous.WriteFiles(func(name string, data []byte) error {
			if name == "definitions.md" {
				return json.Unmarshal(data, &records)
			}
			return nil
		})
		for _, receipt := range records {
			if receipt.ClientRef == clientRef {
				if receipt.ExpectedRevision != expected {
					return SavedLens{}, expected + 1, ErrConflict
				}
				old, _ := json.Marshal(receipt.Spec)
				now, _ := json.Marshal(spec)
				if bytes.Equal(old, now) {
					return receipt, expected + 1, nil
				}
				return SavedLens{}, expected + 1, ErrConflict
			}
		}
	}
	if _, builtin := LensPreset(spec.ID); builtin {
		return SavedLens{}, 0, errors.New("customize a preset under a new custom ID")
	}
	lenses, revision, err := store.ReadLensCatalog(project)
	if err != nil {
		return SavedLens{}, 0, err
	}
	if revision != expected {
		return SavedLens{}, revision, ErrConflict
	}
	for _, previous := range lenses {
		if previous.ClientRef == clientRef {
			return SavedLens{}, revision, ErrConflict
		}
	}
	record := SavedLens{Spec: spec, Version: 1, ClientRef: clientRef, ExpectedRevision: expected}
	found := false
	for i, previous := range lenses {
		if previous.Spec.ID == spec.ID {
			record.Version = previous.Version + 1
			lenses[i] = record
			found = true
			break
		}
	}
	if !found {
		if len(lenses) >= 32 {
			return SavedLens{}, revision, errors.New("a KB can save at most 32 custom lenses")
		}
		lenses = append(lenses, record)
	}
	data, err := json.Marshal(lenses)
	if err != nil {
		return SavedLens{}, revision, err
	}
	bundle, err := ReadFolder(fstest.MapFS{"index.md": {Data: []byte("---\nokf_version: '0.3'\n---\n# KB lens definitions\n")}, "definitions.md": {Data: data}})
	if err != nil {
		return SavedLens{}, revision, err
	}
	revision, err = store.Save(project, lensCatalogBundle, revision, bundle)
	return record, revision, err
}
