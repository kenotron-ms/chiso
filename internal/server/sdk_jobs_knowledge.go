package server

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

type sdkJobKnowledgeTrigger struct {
	ProjectID string    `json:"projectId"`
	Since     time.Time `json:"since"`
}

func knowledgeTriggerMatches(trigger *sdkJobKnowledgeTrigger, change *projectmemory.KnowledgeChange) bool {
	return trigger != nil && change != nil && !change.JobOutput &&
		trigger.ProjectID == change.ProjectID && !change.At.Before(trigger.Since)
}

// The cursor is an optimization only. On restart, the same revisions are
// scanned again, with deterministic run receipts providing durable deduplication.
func (m *sdkJobs) scanKnowledgeChanges() {
	m.mu.Lock()
	jobs := make([]sdkJob, 0, len(m.jobs))
	for _, job := range m.jobs {
		if job.ArchivedAt == nil && job.Enabled && job.KnowledgeTrigger != nil {
			jobs = append(jobs, *job)
		}
	}
	m.mu.Unlock()
	store := m.chats.memoryStore()
	for _, job := range jobs {
		project := job.KnowledgeTrigger.ProjectID
		m.chats.mu.Lock()
		chat := m.chats.chats[job.ChatID]
		allowed := chat != nil && chat.WorkspaceID == project && m.chats.projects[project] != nil
		m.chats.mu.Unlock()
		if !allowed {
			continue
		}
		head, err := store.KnowledgeHead(project)
		if err != nil {
			continue
		}
		if m.knowledgeCursor == nil {
			m.knowledgeCursor = make(map[string]uint64)
		}
		for revision := m.knowledgeCursor[job.ID] + 1; revision <= head; revision++ {
			change, err := store.KnowledgeChange(project, revision)
			if err != nil {
				break
			}
			if knowledgeTriggerMatches(job.KnowledgeTrigger, change) && !m.admitKnowledgeChange(job.ID, *change) {
				break
			}
			m.knowledgeCursor[job.ID] = revision
		}
	}
}

func (m *sdkJobs) admitKnowledgeChange(jobID string, change projectmemory.KnowledgeChange) bool {
	runID := workEventRunID(jobID, "knowledge:"+change.ID())
	m.mu.Lock()
	defer m.mu.Unlock()
	job := m.jobs[jobID]
	if job == nil || job.ArchivedAt != nil || !job.Enabled || !knowledgeTriggerMatches(job.KnowledgeTrigger, &change) {
		return false
	}
	if m.runs[runID] != nil {
		return true
	}
	if _, err := os.Stat(filepath.Join(m.dir, "runs", runID+".json")); err == nil {
		return true
	} else if !errors.Is(err, os.ErrNotExist) {
		return false
	}
	run := m.newRunLocked(job, "knowledge", nil, "pending")
	delete(m.runs, run.ID)
	run.ID = runID
	run.KnowledgeChange = &change
	m.appendLogLocked(run, "knowledge", fmt.Sprintf("Committed project knowledge revision %d.", change.Revision))
	if err := m.saveRunLocked(run); err != nil {
		return false
	}
	m.runs[run.ID] = run
	return true
}
