package projectmemory

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"go.yaml.in/yaml/v4"
)

const LearnedBundle = "learned"

// CaptureSource binds candidate excerpts to an immutable completion and lens.
type CaptureSource struct {
	SourceVersion   uint64            `json:"sourceVersion,omitempty"`
	SourceCitations map[string]string `json:"sourceCitations,omitempty"`
	TargetBundle    string            `json:"targetBundle,omitempty"`
	ContextAfter    time.Time         `json:"contextAfter,omitempty"`
	InputAt         time.Time         `json:"inputAt,omitempty"`
	NewEvidenceIDs  []string          `json:"newEvidenceIds,omitempty"`
	Truncated       bool              `json:"truncated,omitempty"`
	ObservedAt      time.Time         `json:"observedAt"`
	Kind            string
	ID              string
	CompletionID    string
	LensRevision    uint64
	JobOutput       bool
	Evidence        map[string]string
	EvidenceEvents  map[string][]string
}

type Excerpt struct {
	EventID string
	Quote   string
}

var evidenceID = regexp.MustCompile(`^[A-Za-z0-9._:/-]{1,256}$`)

var sensitiveText = regexp.MustCompile("(?i)private key|authorization:|bearer[[:space:]]+|https?://[^ /]+@|(?:api[ _-]?key|password|secret|token)[[:space:]\x22']*[:=]|\\b(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]{12,}|github_pat_[a-z0-9_]+|akia[a-z0-9]{16})\\b")

// SafeEvidence is applied before selection and again before saving excerpts.
func SafeEvidence(text string) bool {
	return utf8.ValidString(text) && !strings.ContainsRune(text, 0) && !sensitiveText.MatchString(text)
}

// SaveCapture appends a source-owned page to the learned bundle. The source
// determines its path, so retries cannot create another page or replace edits.
func (store Store) SaveCapture(project string, source CaptureSource, pageType, title string, excerpts []Excerpt) (uint64, error) {
	if !ValidIdentity(source.Kind) || !evidenceID.MatchString(source.ID) || !evidenceID.MatchString(source.CompletionID) ||
		source.LensRevision == 0 || !ValidIdentity(pageType) || len(title) > 180 ||
		strings.TrimSpace(title) == "" || strings.ContainsAny(title, "\r\n") ||
		!SafeEvidence(title) || len(excerpts) == 0 || len(excerpts) > 12 {
		return 0, errors.New("invalid capture candidate")
	}
	for _, excerpt := range excerpts {
		observed := source.Evidence[excerpt.EventID]
		if !evidenceID.MatchString(excerpt.EventID) || observed == "" || !SafeEvidence(observed) || !SafeEvidence(excerpt.Quote) ||
			strings.TrimSpace(excerpt.Quote) == "" || len(excerpt.Quote) > 4000 ||
			!strings.Contains(observed, excerpt.Quote) {
			return 0, errors.New("capture excerpt is missing exact source evidence")
		}
	}

	name := fmt.Sprintf("captured/%x.md", sha256.Sum256([]byte(source.Kind+"\x00"+source.ID+"\x00"+source.CompletionID)))
	snapshot, revision, err := store.Read(project, store.knowledgeBundle(), 0)
	if errors.Is(err, fs.ErrNotExist) {
		snapshot = newBundle()
		err = putCaptureFile(snapshot, "index.md", []byte("---\nokf_version: '0.3'\n---\n# Project memory\n"))
	}
	if err != nil {
		return 0, err
	}
	if _, exists := snapshot.files[name]; exists {
		return revision, nil
	}

	metadata, err := yaml.Marshal(map[string]any{
		"type": pageType, "title": title, "source_kind": source.Kind, "source_id": source.ID,
		"completion_id": source.CompletionID, "lens_revision": source.LensRevision,
	})
	if err != nil {
		return 0, err
	}
	var body bytes.Buffer
	fmt.Fprintf(&body, "---\n%s---\n\n", metadata)
	for _, excerpt := range excerpts {
		for _, line := range strings.Split(excerpt.Quote, "\n") {
			fmt.Fprintf(&body, "    %s\n", line)
		}
		ids := source.EvidenceEvents[excerpt.EventID]
		if len(ids) == 0 {
			ids = []string{excerpt.EventID}
		}
		for _, id := range ids {
			if !evidenceID.MatchString(id) {
				return 0, errors.New("invalid capture evidence event ID")
			}
		}
		fmt.Fprintf(&body, "\nSource events: `%s`\n\n", strings.Join(ids, "`, `"))
	}
	next := &Bundle{files: maps.Clone(snapshot.files), pages: maps.Clone(snapshot.pages), index: snapshot.index, size: snapshot.size}
	if err := putCaptureFile(next, name, body.Bytes()); err != nil {
		return 0, err
	}
	index := append([]byte(nil), next.files["index.md"]...)
	next.size -= len(index)
	delete(next.files, "index.md")
	label := strings.NewReplacer("\\", "\\\\", "[", "\\[", "]", "\\]", "<", "&lt;", ">", "&gt;").Replace(title)
	index = fmt.Appendf(index, "\n- [%s](%s)\n", label, name)
	if err := putCaptureFile(next, "index.md", index); err != nil {
		return 0, err
	}
	return store.SaveKnowledge(project, revision, next, KnowledgeChange{
		CauseType: source.Kind, CauseID: source.CompletionID, SourceID: source.ID, Documents: []string{name}, LensRevision: source.LensRevision, JobOutput: source.JobOutput,
	})
}

func putCaptureFile(bundle *Bundle, name string, data []byte) error {
	return bundle.readFile(name, 0600, func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(data)), nil
	})
}
