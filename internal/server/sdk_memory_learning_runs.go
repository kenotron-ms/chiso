package server

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

// Operational receipts contain identifiers and error codes, not copied source
// text. Source admission is always reconciled with the atomic OKF receipt first.
type memoryLearningRun struct {
	NewEvidenceIDs []string  `json:"newEvidenceIds,omitempty"`
	InputBytes     int       `json:"inputBytes,omitempty"`
	InputDigest    string    `json:"inputDigest,omitempty"`
	EvidenceIDs    []string  `json:"evidenceIds,omitempty"`
	DocumentPaths  []string  `json:"documentPaths,omitempty"`
	Truncated      bool      `json:"truncated,omitempty"`
	ID             string    `json:"id"`
	SourceKind     string    `json:"sourceKind"`
	SourceID       string    `json:"sourceId"`
	CompletionID   string    `json:"completionId"`
	Model          string    `json:"model"`
	LensRevision   uint64    `json:"lensRevision"`
	Attempts       int       `json:"attempts"`
	StartedAt      time.Time `json:"startedAt"`
	FinishedAt     time.Time `json:"finishedAt,omitempty"`
	RetryAt        time.Time `json:"retryAt,omitempty"`
	Status         string    `json:"status"`
	Revision       uint64    `json:"revision,omitempty"`
}

func (h *sdkChatHost) memoryLearningRunPath(project string, source projectmemory.CaptureSource) string {
	key := sha256.Sum256([]byte(source.Kind + "\x00" + source.ID + "\x00" + source.CompletionID))
	return filepath.Join(h.dir, "project-memory", project, "learning-runs", fmt.Sprintf("%x.json", key))
}

func (h *sdkChatHost) beginMemoryLearning(project string, source projectmemory.CaptureSource, settings projectmemory.CaptureSettings) (memoryLearningRun, bool) {
	path := h.memoryLearningRunPath(project, source)
	var previous memoryLearningRun
	data, _ := os.ReadFile(path)
	_ = json.Unmarshal(data, &previous)
	if previous.LensRevision == settings.Revision && previous.RetryAt.After(time.Now()) {
		return previous, false
	}
	attempts := previous.Attempts + 1
	if previous.LensRevision != settings.Revision {
		attempts = 1
	}
	run := memoryLearningRun{ID: sdkID(), SourceKind: source.Kind, SourceID: source.ID, CompletionID: source.CompletionID, Model: settings.LearningModel, LensRevision: settings.Revision, Attempts: attempts, StartedAt: time.Now().UTC(), Status: "running"}
	return run, writeJobFile(path, run) == nil
}

func (h *sdkChatHost) finishMemoryLearning(project string, source projectmemory.CaptureSource, run memoryLearningRun, status string, revision uint64) {
	run.Status, run.Revision, run.FinishedAt = status, revision, time.Now().UTC()
	if status != "committed" {
		run.RetryAt = run.FinishedAt.Add(time.Duration(1<<min(run.Attempts, 6)) * 15 * time.Second)
	}
	_ = writeJobFile(h.memoryLearningRunPath(project, source), run)
}
