package projectmemory

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"go.yaml.in/yaml/v4"
)

const MaxDreamPages = 128

const (
	FactoryTastePage         = "learning/factory-taste-and-routing.md"
	FactoryOpportunitiesPage = "learning/factory-opportunities.md"
)

func isFactoryDreamPage(path string) bool {
	return path == FactoryTastePage || path == FactoryOpportunitiesPage
}

var capturedPage = regexp.MustCompile(`^captured/[a-f0-9]{64}\.md$`)

var dreamNote = regexp.MustCompile(`\n<!-- chiso-dream -->\n(?:Review this claim against the current project lens\.|Duplicate claim\. See \[canonical page\]\([a-f0-9]{64}\.md\)\.)\n\z`)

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
	snapshot, head, err := store.Read(project, store.knowledgeBundle(), 0)
	if err != nil {
		return 0, err
	}
	if head != proposal.BaseRevision {
		return 0, ErrConflict
	}
	next := &Bundle{files: maps.Clone(snapshot.files), pages: maps.Clone(snapshot.pages), index: snapshot.index, size: snapshot.size}
	fingerprints := map[string]string{}
	if data := snapshot.files["learning-state.md"]; data != nil {
		if json.Unmarshal(data, &fingerprints) != nil {
			return 0, errors.New("invalid learning write receipts")
		}
	}
	learningChanged := false
	documents := make([]string, 0, len(proposal.Edits))
	for _, edit := range proposal.Edits {
		if !validPath(edit.Path) || edit.Path != "index.md" && !capturedPage.MatchString(edit.Path) && !learningPath.MatchString(edit.Path) {
			return 0, fmt.Errorf("cannot edit %q through dreaming", edit.Path)
		}
		existing, exists := next.files[edit.Path]
		if exists != (edit.Before != "") || !bytes.Equal(existing, []byte(edit.Before)) {
			return 0, ErrConflict
		}
		if !rollback && edit.Path != "index.md" {
			document, ok := next.pages[edit.Path]
			if ok {
				if document.Pinned || document.SourceKind == "" {
					return 0, fmt.Errorf("protected page %q", edit.Path)
				}
			} else if !isFactoryDreamPage(edit.Path) {
				return 0, fmt.Errorf("protected page %q", edit.Path)
			}
		}
		if learningPath.MatchString(edit.Path) {
			if exists {
				meta, body := learningMeta(existing)
				if fingerprints[edit.Path] != fmt.Sprintf("%x", sha256.Sum256(existing)) || meta.BodyHash != fmt.Sprintf("%x", sha256.Sum256([]byte(body))) {
					return 0, errors.New("dream cannot overwrite a manually edited page")
				}
			}
			learningChanged = true
			if edit.After == "" {
				delete(fingerprints, edit.Path)
			} else {
				fingerprints[edit.Path] = fmt.Sprintf("%x", sha256.Sum256([]byte(edit.After)))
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
	if learningChanged {
		if err := rebuildLearningIndex(next, fingerprints); err != nil {
			return 0, err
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
	snapshot, revision, err := store.Read(project, store.knowledgeBundle(), 0)
	if err != nil {
		return 0, nil, err
	}
	pages := make(map[string]string)
	fingerprints := map[string]string{}
	if data := snapshot.files["learning-state.md"]; data != nil {
		if json.Unmarshal(data, &fingerprints) != nil {
			return 0, nil, errors.New("invalid learning write receipts")
		}
	}
	remaining := 128 << 10
	for _, name := range slices.Sorted(maps.Keys(snapshot.pages)) {
		page := snapshot.pages[name]
		if page.Pinned || page.SourceKind == "" || !capturedPage.MatchString(name) && !learningPath.MatchString(name) {
			continue
		}
		text := string(snapshot.files[name])
		if learningPath.MatchString(name) {
			meta, body := learningMeta([]byte(text))
			if page.SourceKind != "learning" || fingerprints[name] != fmt.Sprintf("%x", sha256.Sum256([]byte(text))) || meta.BodyHash != fmt.Sprintf("%x", sha256.Sum256([]byte(body))) {
				continue
			}
		}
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

// ModelDreamProposal keeps original evidence and provenance outside the model's
// editable prose. A proposal is reviewed before checked promotion; no model
// response can edit manual pages, source receipts or its own lens definition.
func ModelDreamProposal(project, runID string, revision uint64, lens CaptureSettings, processor ProcessorMetadata, pages map[string]string, result LearningResult) (DreamProposal, error) {
	proposal := DreamProposal{BaseRevision: revision, LensRevision: lens.Revision, Edits: []DreamEdit{}}
	if len(result.Pages) > 12 {
		return proposal, errors.New("too many dream edits")
	}
	seen := map[string]bool{}
	for _, page := range result.Pages {
		before, ok := pages[page.Path]
		factoryNew := !ok && isFactoryDreamPage(page.Path)
		if (!ok && !factoryNew) || seen[page.Path] || page.Remove || strings.TrimSpace(page.Body) == "" || len(page.Body) > 12000 || len(page.Summary) > 500 || strings.TrimSpace(page.Summary) == "" || strings.ContainsAny(page.Summary, "\r\n") || !SafeEvidence(page.Body+page.Summary) || (!factoryNew && len(page.Sources) == 0) || len(page.Sources) > 12 {
			return proposal, errors.New("invalid dream page")
		}
		seen[page.Path] = true
		var citations strings.Builder
		for _, source := range page.Sources {
			original, exists := pages[source.EventID]
			if exists {
				if strings.TrimSpace(source.Quote) == "" || len(source.Quote) > 4000 || !strings.Contains(original, source.Quote) || !SafeEvidence(source.Quote) {
					return proposal, errors.New("dream quote does not match its bounded knowledge snapshot")
				}
				bundle := lens.TargetBundle
				if bundle == "" {
					bundle = LearnedBundle
				}
				fmt.Fprintf(&citations, "\n- Consolidation source [%s](/api/sdk-projects/%s/memory/%s?%s):\n", source.EventID, project, bundle, url.Values{"revision": {fmt.Sprint(revision)}, "page": {source.EventID}}.Encode())
				for _, line := range strings.Split(source.Quote, "\n") {
					fmt.Fprintf(&citations, "  > %s\n", line)
				}
			} else if isFactoryDreamPage(page.Path) && strings.HasPrefix(source.EventID, "Work #") && strings.TrimSpace(source.Quote) != "" && len(source.Quote) <= 4000 && SafeEvidence(source.Quote) {
				fmt.Fprintf(&citations, "\n- Factory receipt %s:\n", source.EventID)
				for _, line := range strings.Split(source.Quote, "\n") {
					fmt.Fprintf(&citations, "  > %s\n", line)
				}
			} else {
				return proposal, errors.New("dream quote does not match its bounded knowledge snapshot")
			}
		}
		metadata := map[string]any{}
		evidence := ""
		if ok {
			_, rest, _ := strings.Cut(before, "\n")
			header, oldBody, hasHeader := strings.Cut(rest, "\n---\n")
			if !hasHeader {
				return proposal, errors.New("invalid source metadata")
			}
			if yaml.Unmarshal([]byte(header), &metadata) != nil {
				return proposal, errors.New("invalid source metadata")
			}
			evidence = oldBody
			if _, oldEvidence, found := strings.Cut(oldBody, "## Evidence\n"); found {
				evidence = oldEvidence
			}
		} else {
			title := "Factory Taste and Routing Profile"
			if page.Path == FactoryOpportunitiesPage {
				title = "Suggested Factory Opportunities"
			}
			metadata["title"] = title
			metadata["source_kind"] = "dream-factory"
		}
		body := "\n" + page.Body + "\n\n## Evidence\n" + evidence + citations.String()
		if len(body) > 64<<10 {
			return proposal, errors.New("dream evidence history exceeds page bound")
		}
		metadata["summary"], metadata["dream_run_id"], metadata["dream_model"], metadata["dream_harness"], metadata["dream_provider"], metadata["dream_effort"], metadata["dream_lens_revision"] = page.Summary, runID, processor.Model, processor.Harness, processor.Provider, processor.Effort, lens.Revision
		if learningPath.MatchString(page.Path) {
			metadata["learning_body_hash"] = fmt.Sprintf("%x", sha256.Sum256([]byte(body)))
		}
		encoded, err := yaml.Marshal(metadata)
		if err != nil {
			return proposal, err
		}
		after := "---\n" + string(encoded) + "---\n" + body
		proposal.Edits = append(proposal.Edits, DreamEdit{Path: page.Path, Before: before, After: after})
	}
	return proposal, nil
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
			after += "\n<!-- chiso-dream -->\n" + note + "\n"
		}
		if before != after {
			proposal.Edits = append(proposal.Edits, DreamEdit{Path: name, Before: before, After: after})
		}
	}
	return proposal, nil
}
