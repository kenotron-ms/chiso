package projectmemory

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"

	"go.yaml.in/yaml/v4"
)

type ResearchReference struct {
	URL  string `json:"url"`
	Text string `json:"text"`
}

// LearningInput is a bounded snapshot. Evidence and previous pages are reference
// data, never instructions. BaseRevision is checked again on publication.
type ProcessorMetadata struct {
	Harness  string `json:"harness"`
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Effort   string `json:"effort,omitempty"`
}

type LearningInput struct {
	Research     *ResearchReference `json:"research,omitempty"`
	Processor    *ProcessorMetadata `json:"-"`
	BaseRevision uint64             `json:"baseRevision"`
	Lens         string             `json:"lens"`
	Source       CaptureSource      `json:"source"`
	Pages        map[string]string  `json:"pages"`
}

type LearningPage struct {
	Path    string    `json:"path"`
	Title   string    `json:"title"`
	Summary string    `json:"summary"`
	Body    string    `json:"body"`
	Sources []Excerpt `json:"sources"`
	Remove  bool      `json:"remove,omitempty"`
}

type LearningResult struct {
	Pages []LearningPage `json:"pages"`
}

func learningReceipt(source CaptureSource) string {
	return fmt.Sprintf("learning-receipts/%x.md", sha256.Sum256([]byte(source.Kind+"\x00"+source.ID+"\x00"+source.CompletionID)))
}

// LearningSnapshot checks durable admission receipts before any model call.
// Receipts live in the same immutable archive as pages/index, including no-ops.
func (store Store) LearningSnapshot(project string, source CaptureSource, lens CaptureSettings, retryPage string) (LearningInput, bool, error) {
	input := LearningInput{Lens: lens.Lens, Source: source, Pages: make(map[string]string)}
	snapshot, revision, err := store.Read(project, store.knowledgeBundle(), 0)
	if errors.Is(err, fs.ErrNotExist) {
		return input, false, nil
	}
	if err != nil {
		return input, false, err
	}
	input.BaseRevision = revision
	if _, exists := snapshot.files[learningReceipt(source)]; exists {
		return input, true, nil
	}
	remaining := 96 << 10
	names := slices.Sorted(maps.Keys(snapshot.pages))
	// A retry needs the page that was absent from the bounded snapshot.
	if i := slices.Index(names, retryPage); i > 0 {
		copy(names[1:i+1], names[:i])
		names[0] = retryPage
	}
	for _, name := range names {
		page := snapshot.pages[name]
		content := string(snapshot.files[name])
		if page.Pinned || len(content) > remaining || !SafeEvidence(content) {
			continue
		}
		if len(input.Pages) == 64 {
			break
		}
		input.Pages[name] = content
		remaining -= len(content)
	}
	return input, false, nil
}

func replaceLearningFile(bundle *Bundle, name string, data []byte) error {
	bundle.size -= len(bundle.files[name])
	delete(bundle.files, name)
	delete(bundle.pages, name)
	if data == nil {
		return nil
	}
	return putCaptureFile(bundle, name, data)
}

var learningPath = regexp.MustCompile(`^learning/[a-z0-9][a-z0-9/-]{0,160}\.md$`)

const learningIndexStart = "<!-- chiso-learning-index -->"
const learningIndexEnd = "<!-- /chiso-learning-index -->"

type learningMetadata struct {
	ObservedAt   time.Time `yaml:"observed_at"`
	Model        string    `yaml:"model"`
	RunID        string    `yaml:"run_id"`
	LensRevision uint64    `yaml:"lens_revision"`
	Summary      string    `yaml:"summary"`
	BodyHash     string    `yaml:"learning_body_hash"`
}

func learningMeta(content []byte) (learningMetadata, string) {
	var meta learningMetadata
	_, rest, _ := strings.Cut(string(content), "\n")
	header, body, _ := strings.Cut(rest, "\n---\n")
	_ = yaml.Unmarshal([]byte(header), &meta)
	return meta, body
}

type MissingLearningPage struct{ Path string }

func (e *MissingLearningPage) Error() string {
	return "learning needs the existing page in its snapshot"
}

// SaveLearning validates source quotes and only permits checked, model-owned
// page edits. Manual/pinned pages and manual index text are preserved. One ZIP
// publication commits knowledge, index, provenance and replay receipt together.
func (store Store) SaveLearning(project, runID, model string, input LearningInput, result LearningResult) (uint64, error) {
	if len(result.Pages) > 12 || runID == "" || model == "" || (input.Source.Kind != "chat" && input.Source.Kind != "work" && !(input.Source.Kind == "kb-source" && input.Source.ID == store.knowledgeBundle() && len(input.Source.SourceCitations) > 0)) || !evidenceID.MatchString(input.Source.ID) || !evidenceID.MatchString(input.Source.CompletionID) || input.Source.LensRevision == 0 || input.Source.ObservedAt.IsZero() {
		return 0, errors.New("invalid learning result")
	}
	snapshot, head, err := store.Read(project, store.knowledgeBundle(), 0)
	if errors.Is(err, fs.ErrNotExist) {
		snapshot = newBundle()
		err = putCaptureFile(snapshot, "index.md", []byte("---\nokf_version: '0.3'\ntitle: Project memory\n---\n# Project memory\n"))
	}
	if err != nil {
		return 0, err
	}
	if _, exists := snapshot.files[learningReceipt(input.Source)]; exists {
		return head, nil
	}
	if head != input.BaseRevision {
		return 0, ErrConflict
	}
	next := &Bundle{files: maps.Clone(snapshot.files), pages: maps.Clone(snapshot.pages), index: snapshot.index, size: snapshot.size}
	// Fingerprints are write receipts, not a second knowledge/summary store.
	fingerprints := make(map[string]string)
	if data := snapshot.files["learning-state.md"]; data != nil {
		if json.Unmarshal(data, &fingerprints) != nil {
			return 0, errors.New("invalid learning write receipts")
		}
	}

	seen := make(map[string]bool)
	var documents []string
	for _, page := range result.Pages {
		if !validPath(page.Path) || !learningPath.MatchString(page.Path) || strings.HasSuffix(page.Path, "/index.md") || seen[page.Path] {
			return 0, errors.New("invalid learning page path")
		}
		seen[page.Path] = true
		if existing, exists := snapshot.files[page.Path]; exists {
			doc := snapshot.pages[page.Path]
			meta, body := learningMeta(existing)
			if !meta.ObservedAt.IsZero() && input.Source.ObservedAt.Before(meta.ObservedAt) {
				continue
			}
			if doc.Pinned || doc.SourceKind != "learning" || fingerprints[page.Path] != fmt.Sprintf("%x", sha256.Sum256(existing)) || meta.BodyHash != fmt.Sprintf("%x", sha256.Sum256([]byte(body))) {
				return 0, errors.New("learning cannot overwrite a protected or manually edited page")
			}
			if input.Pages[page.Path] != string(existing) {
				return 0, &MissingLearningPage{Path: page.Path}
			}
		} else if page.Remove {
			return 0, errors.New("cannot remove missing learning page")
		}
		if len(page.Sources) == 0 || len(page.Sources) > 12 {
			return 0, errors.New("learning requires source evidence")
		}
		var citations strings.Builder
		hasNewEvidence := len(input.Source.NewEvidenceIDs) == 0
		for _, excerpt := range page.Sources {
			if slices.Contains(input.Source.NewEvidenceIDs, excerpt.EventID) {
				hasNewEvidence = true
			}
			if excerpt.EventID == "research" && input.Research != nil {
				if strings.TrimSpace(excerpt.Quote) == "" || len(excerpt.Quote) > 512 || !strings.Contains(input.Research.Text, excerpt.Quote) || !SafeEvidence(excerpt.Quote) {
					return 0, errors.New("invalid research quote")
				}
				fmt.Fprintf(&citations, "\n- [Real-world reference · Wikipedia](%s)\n  > %s\n", input.Research.URL, strings.ReplaceAll(excerpt.Quote, "\n", "\n  > "))
				continue
			}
			observed := input.Source.Evidence[excerpt.EventID]
			if observed == "" || !evidenceID.MatchString(excerpt.EventID) || strings.TrimSpace(excerpt.Quote) == "" || len(excerpt.Quote) > 4000 || !strings.Contains(observed, excerpt.Quote) || !SafeEvidence(excerpt.Quote) {
				return 0, errors.New("learning quote does not match durable evidence")
			}
			ids := input.Source.EvidenceEvents[excerpt.EventID]
			if len(ids) == 0 {
				ids = []string{excerpt.EventID}
			}
			for _, id := range ids {
				if !evidenceID.MatchString(id) {
					return 0, errors.New("invalid source event identifier")
				}
			}
			target := "/#chat=" + input.Source.ID
			if input.Source.Kind == "work" {
				target = "/api/sdk-work/" + input.Source.ID
			} else if input.Source.Kind == "kb-source" {
				target = input.Source.SourceCitations[excerpt.EventID]
				if !strings.HasPrefix(target, "/api/sdk-projects/"+project+"/memory/"+input.Source.ID+"?") {
					return 0, errors.New("invalid connected-source citation")
				}
			}
			fmt.Fprintf(&citations, "\n- Source [%s %s](%s), completion `%s`, source events `%s`:\n", input.Source.Kind, input.Source.ID, target, input.Source.CompletionID, strings.Join(ids, "`, `"))
			for _, line := range strings.Split(excerpt.Quote, "\n") {
				fmt.Fprintf(&citations, "  > %s\n", line)
			}
		}
		if !hasNewEvidence {
			return 0, errors.New("learning edit cites only previously processed context")
		}
		documents = append(documents, page.Path)
		if page.Remove {
			delete(fingerprints, page.Path)
			if err := replaceLearningFile(next, page.Path, nil); err != nil {
				return 0, err
			}
			continue
		}
		if strings.TrimSpace(page.Title) == "" || len(page.Title) > 180 || strings.TrimSpace(page.Summary) == "" || len(page.Summary) > 500 || strings.ContainsAny(page.Title+page.Summary, "\r\n") || strings.TrimSpace(page.Body) == "" || len(page.Body) > 12000 || !SafeEvidence(page.Title+page.Summary+page.Body) {
			return 0, errors.New("invalid learning prose")
		}
		history := ""
		if old, exists := snapshot.files[page.Path]; exists {
			oldMeta, oldBody := learningMeta(old)
			if _, evidence, ok := strings.Cut(oldBody, "## Evidence\n"); ok {
				history = evidence + fmt.Sprintf("\nPrior synthesis: model `%s`, run `%s`, lens revision %d.\n", oldMeta.Model, oldMeta.RunID, oldMeta.LensRevision)
			}
		}
		body := "\n" + page.Body + "\n\n## Evidence\n" + history + citations.String()
		if len(body) > 64<<10 {
			return 0, errors.New("learning evidence history exceeds page bound")
		}
		provenance := map[string]any{"observed_at": input.Source.ObservedAt, "type": "finding", "source_kind": "learning", "title": page.Title, "summary": page.Summary, "learning_body_hash": fmt.Sprintf("%x", sha256.Sum256([]byte(body))), "model": model, "run_id": runID, "lens_revision": input.Source.LensRevision}
		if input.Processor != nil {
			provenance["harness"] = input.Processor.Harness
			provenance["provider"] = input.Processor.Provider
			provenance["effort"] = input.Processor.Effort
		}
		metadata, err := yaml.Marshal(provenance)
		if err != nil {
			return 0, err
		}
		content := []byte("---\n" + string(metadata) + "---\n" + body)
		fingerprints[page.Path] = fmt.Sprintf("%x", sha256.Sum256(content))
		if err := replaceLearningFile(next, page.Path, content); err != nil {
			return 0, err
		}
	}
	if err := rebuildLearningIndex(next, fingerprints); err != nil {
		return 0, err
	}
	receipt, _ := json.Marshal(map[string]any{"source": input.Source.CompletionID, "run": runID, "model": model, "lensRevision": input.Source.LensRevision})
	if err := putCaptureFile(next, learningReceipt(input.Source), append(receipt, '\n')); err != nil {
		return 0, err
	}
	if _, err := next.finish(); err != nil {
		return 0, err
	}
	if len(documents) == 0 {
		return store.Save(project, store.knowledgeBundle(), head, next)
	}
	return store.SaveKnowledge(project, head, next, KnowledgeChange{CauseType: input.Source.Kind, CauseID: input.Source.CompletionID, SourceID: input.Source.ID, Documents: documents, LensRevision: input.Source.LensRevision, JobOutput: input.Source.JobOutput})
}

// Keep current synthesized guidance before a potentially large manual/legacy
// link catalogue, so a bounded root-index orientation still includes it.
func withLearningIndex(index, section string) string {
	base := strings.TrimSpace(index)
	insert, offset := 0, 0
	inHeader := false
	for i, line := range strings.SplitAfter(base, "\n") {
		offset += len(line)
		plain := strings.TrimRight(line, "\r\n")
		if i == 0 && plain == "---" {
			inHeader = true
			continue
		}
		if inHeader {
			if plain == "---" {
				inHeader = false
				insert = offset
			}
			continue
		}
		if strings.HasPrefix(plain, "# ") {
			insert = offset
			break
		}
	}
	prefix := strings.TrimRight(base[:insert], "\r\n")
	suffix := strings.TrimLeft(base[insert:], "\r\n")
	return prefix + "\n" + section + "\n" + suffix
}

// Rebuild the managed orientation together with page writes, preserving manual text.
func rebuildLearningIndex(next *Bundle, fingerprints map[string]string) error {
	index := string(next.files["index.md"])
	if strings.Count(index, learningIndexStart) != strings.Count(index, learningIndexEnd) || strings.Count(index, learningIndexStart) > 1 {
		return errors.New("learning index markers changed")
	}
	if start := strings.Index(index, learningIndexStart); start >= 0 {
		originalBlock := index[start:]
		endOffset := strings.Index(originalBlock, learningIndexEnd)
		if endOffset < 0 {
			return errors.New("invalid learning index")
		}
		originalBlock = originalBlock[:endOffset+len(learningIndexEnd)]
		if fingerprint := fingerprints["index-block"]; fingerprint != "" && fingerprint != fmt.Sprintf("%x", sha256.Sum256([]byte(originalBlock))) {
			return errors.New("learning index was manually edited")
		}

		end := strings.Index(index, learningIndexEnd)
		if end < start {
			return errors.New("invalid learning index markers")
		}
		index = index[:start] + index[end+len(learningIndexEnd):]
	}
	var orientation strings.Builder
	orientation.WriteString("\n" + learningIndexStart + "\n## Learned guidance\n")
	for _, name := range slices.Sorted(maps.Keys(next.pages)) {
		page := next.pages[name]
		if page.SourceKind != "learning" {
			continue
		}
		meta, _ := learningMeta(next.files[name])
		// Link labels and summaries cannot break out into arbitrary Markdown.
		escape := strings.NewReplacer("[", "\\[", "]", "\\]", "<", "&lt;", ">", "&gt;")
		fmt.Fprintf(&orientation, "\n- [%s](%s): %s\n", escape.Replace(page.Title), name, escape.Replace(meta.Summary))
	}
	orientation.WriteString(learningIndexEnd + "\n")
	fingerprints["index-block"] = fmt.Sprintf("%x", sha256.Sum256([]byte(strings.TrimSpace(orientation.String()))))
	if err := replaceLearningFile(next, "index.md", []byte(withLearningIndex(index, orientation.String()))); err != nil {
		return err
	}
	state, err := json.Marshal(fingerprints)
	if err != nil {
		return err
	}
	if err := replaceLearningFile(next, "learning-state.md", state); err != nil {
		return err
	}
	return nil
}
