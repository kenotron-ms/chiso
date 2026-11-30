package projectmemory

import (
	"bytes"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
)

const MaxDreamPages = 128

var capturedPage = regexp.MustCompile(`^captured/[a-f0-9]{64}\.md$`)

var dreamNote = regexp.MustCompile(`\n<!-- muxterm-dream -->\n(?:Review this claim against the current project lens\.|Duplicate claim\. See \[canonical page\]\([a-f0-9]{64}\.md\)\.)\n\z`)

// DreamProposal contains the input versions and the exact edits under review.
type DreamProposal struct {
	BaseRevision uint64      `json:"baseRevision"`
	LensRevision uint64      `json:"lensRevision"`
	Edits        []DreamEdit `json:"edits"`
}

type DreamEdit struct {
	Path   string `json:"path"`
	Before string `json:"before"`
	After  string `json:"after"`
}

func (store Store) ApplyDream(project, runID string, proposal DreamProposal, rollback bool) (uint64, error) {
	snapshot, head, err := store.Read(project, LearnedBundle, 0)
	if err != nil {
		return 0, err
	}
	if head != proposal.BaseRevision {
		return 0, ErrConflict
	}
	next := &Bundle{files: maps.Clone(snapshot.files), pages: maps.Clone(snapshot.pages), index: snapshot.index, size: snapshot.size}
	documents := make([]string, 0, len(proposal.Edits))
	for _, edit := range proposal.Edits {
		if !validPath(edit.Path) || edit.Path != "index.md" && !capturedPage.MatchString(edit.Path) {
			return 0, fmt.Errorf("cannot edit %q through dreaming", edit.Path)
		}
		existing, exists := next.files[edit.Path]
		if exists != (edit.Before != "") || !bytes.Equal(existing, []byte(edit.Before)) {
			return 0, ErrConflict
		}
		if !rollback && edit.Path != "index.md" {
			document, ok := next.pages[edit.Path]
			if !ok || document.Pinned || document.SourceKind == "" {
				return 0, fmt.Errorf("protected page %q", edit.Path)
			}
		}
		documents = append(documents, edit.Path)
		next.size -= len(existing)
		delete(next.files, edit.Path)
		delete(next.pages, edit.Path)
		if edit.After != "" {
			if err := putCaptureFile(next, edit.Path, []byte(edit.After)); err != nil {
				return 0, err
			}
		}
	}
	if _, err := next.finish(); err != nil {
		return 0, err
	}
	if _, exists := next.files["index.md"]; !exists {
		return 0, errors.New("dream cannot remove the index")
	}
	cause := "dream"
	if rollback {
		cause = "dream-rollback"
	}
	return store.SaveKnowledge(project, head, next, KnowledgeChange{
		CauseType: cause, CauseID: runID, Documents: documents, LensRevision: proposal.LensRevision,
	})
}

// DreamSnapshot exposes only bounded, unpinned captured pages to the selected
// processor. Other documents and user-authored index content stay local.
func (store Store) DreamSnapshot(project string) (uint64, map[string]string, error) {
	snapshot, revision, err := store.Read(project, LearnedBundle, 0)
	if err != nil {
		return 0, nil, err
	}
	pages := make(map[string]string)
	remaining := 128 << 10
	for _, name := range slices.Sorted(maps.Keys(snapshot.pages)) {
		page := snapshot.pages[name]
		if page.Pinned || page.SourceKind == "" || !capturedPage.MatchString(name) {
			continue
		}
		text := string(snapshot.files[name])
		if len(text) > remaining || !SafeEvidence(text) {
			continue
		}
		pages[name] = text
		remaining -= len(text)
		if len(pages) == MaxDreamPages {
			break
		}
	}
	return revision, pages, nil
}

// ProposeDream uses a local processor. Duplicate claims point to a canonical
// page while retaining their original evidence and source identifiers.
func (store Store) ProposeDream(project string, lens CaptureSettings) (DreamProposal, error) {
	revision, pages, err := store.DreamSnapshot(project)
	proposal := DreamProposal{BaseRevision: revision, LensRevision: lens.Revision, Edits: []DreamEdit{}}
	if err != nil {
		return proposal, err
	}
	type claim struct {
		pageType, text string
	}
	canonical := make(map[claim]string)
	for _, name := range slices.Sorted(maps.Keys(pages)) {
		before := pages[name]
		base := dreamNote.ReplaceAllString(before, "")
		document, err := parseDocument([]byte(base))
		if err != nil {
			return proposal, err
		}
		var quotes []string
		for _, line := range strings.Split(base, "\n") {
			if quote, ok := strings.CutPrefix(line, "    "); ok {
				quotes = append(quotes, strings.Join(strings.Fields(quote), " "))
			}
		}
		if len(quotes) == 0 {
			continue
		}
		key := claim{document.Type, strings.Join(quotes, "\n")}
		_, selected := lens.Select(CaptureSource{Evidence: map[string]string{"claim": key.text}})
		var note string
		if len(selected) == 0 {
			note = "Review this claim against the current project lens."
		} else if first := canonical[key]; first != "" {
			note = fmt.Sprintf("Duplicate claim. See [canonical page](%s).", strings.TrimPrefix(first, "captured/"))
		} else {
			canonical[key] = name
		}
		after := base
		if note != "" {
			after += "\n<!-- muxterm-dream -->\n" + note + "\n"
		}
		if before != after {
			proposal.Edits = append(proposal.Edits, DreamEdit{Path: name, Before: before, After: after})
		}
	}
	return proposal, nil
}
