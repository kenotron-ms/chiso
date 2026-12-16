package server

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/kenotron-ms/chiso/internal/commandwatch"
)

type sdkJobSignalTrigger struct {
	SourceJobIDs []string                 `json:"sourceJobIds"`
	Types        []string                 `json:"types"`
	Subjects     []string                 `json:"subjects,omitempty"`
	Predicates   []commandwatch.Predicate `json:"predicates,omitempty"`
	Replay       bool                     `json:"replay,omitempty"`
	ReplayKey    string                   `json:"replayKey,omitempty"`
	// The host replaces these fields on creation or an explicit filter revision.
	ID          string         `json:"id"`
	Since       time.Time      `json:"since"`
	ProjectID   string         `json:"projectId"`
	ProjectPath string         `json:"projectPath"`
	Cursors     map[string]int `json:"cursors,omitempty"`
}

type sdkJobSignalReaction struct {
	SubscriptionID string            `json:"subscriptionId"`
	Event          sdkDetectorSignal `json:"event"`
}

func (reaction sdkJobSignalReaction) MarshalJSON() ([]byte, error) {
	type reactionJSON sdkJobSignalReaction
	return json.Marshal(struct {
		reactionJSON
		EventJSON string `json:"eventJson"`
	}{reactionJSON(reaction), detectorSignalInspectionJSON(&reaction.Event)})
}

func (trigger sdkJobSignalTrigger) MarshalJSON() ([]byte, error) {
	type triggerJSON sdkJobSignalTrigger
	if trigger.Predicates == nil {
		trigger.Predicates = []commandwatch.Predicate{}
	}
	raw, err := json.Marshal(trigger.Predicates)
	if err != nil {
		return nil, err
	}
	return json.Marshal(struct {
		triggerJSON
		PredicatesJSON string `json:"predicatesJson"`
	}{triggerJSON(trigger), string(raw)})
}

// Caller holds m.mu; the caller has read target scope under the chat lock first.
func (m *sdkJobs) validateSignalTriggerLocked(trigger *sdkJobSignalTrigger, chatID, projectID, projectPath string) error {
	if trigger == nil {
		return nil
	}
	if len(trigger.SourceJobIDs) == 0 || len(trigger.SourceJobIDs) > 16 || len(trigger.Types) == 0 || len(trigger.Types) > 16 || len(trigger.Subjects) > 32 || len(trigger.Predicates) > 8 {
		return errors.New("signal trigger requires 1–16 source jobs, 1–16 types, at most 32 subjects and 8 predicates")
	}
	if len(trigger.ReplayKey) > 128 || trigger.Replay && trigger.ReplayKey == "" {
		return errors.New("explicit replay requires a stable replayKey of 1–128 bytes; reuse it after an uncertain acknowledgement")
	}
	seen := map[string]bool{}
	for _, id := range trigger.SourceJobIDs {
		source := m.jobs[id]
		if seen[id] || source == nil || source.ArchivedAt != nil || source.Watch == nil || source.Watch.Command == nil || !source.Watch.Command.EmitsSignals() {
			return errors.New("signal sources must be distinct, existing detector Jobs with signal delivery")
		}
		if source.ChatID == chatID || source.Watch.ProjectID != projectID || source.Watch.ExecutionDirectory != projectPath {
			return errors.New("signal source and reaction require distinct chats in the same project and directory on this machine")
		}
		seen[id] = true
	}
	for _, value := range append(slices.Clone(trigger.Types), trigger.Subjects...) {
		if value == "" || len(value) > 512 {
			return errors.New("signal type and subject filters must be nonempty bounded literal strings")
		}
	}
	for _, predicate := range trigger.Predicates {
		if err := commandwatch.ValidateDataPredicate(predicate); err != nil {
			return err
		}
	}
	trigger.ProjectID, trigger.ProjectPath = projectID, projectPath
	return nil
}

func initializeSignalTrigger(jobID string, trigger *sdkJobSignalTrigger) {
	if trigger == nil {
		return
	}
	definition := *trigger
	definition.ID, definition.Since = "", time.Time{}
	definition.Cursors = nil
	raw, _ := json.Marshal(definition)
	trigger.ID = fmt.Sprintf("subscription-%x", sha256.Sum256(append([]byte(jobID+":"), raw...)))
	if trigger.Replay {
		// Replay admission identity belongs to the explicit human/setup key,
		// independent of a client's JSON formatting or filter serialization.
		trigger.ID = fmt.Sprintf("subscription-%x", sha256.Sum256([]byte(jobID+":replay:"+trigger.ReplayKey)))
	}
	trigger.Since = time.Now().UTC()
	trigger.Cursors = map[string]int{}
	if trigger.Replay {
		trigger.Since = time.Time{}
	}
}

func sameSignalTriggerDefinition(a, b *sdkJobSignalTrigger) bool {
	if a == nil || b == nil {
		return a == b
	}
	left, right := *a, *b
	left.ID, right.ID = "", ""
	left.Since, right.Since = time.Time{}, time.Time{}
	left.Cursors, right.Cursors = nil, nil
	x, _ := json.Marshal(left)
	y, _ := json.Marshal(right)
	return string(x) == string(y)
}

func (m *sdkJobs) startSignalCursorLocked(trigger *sdkJobSignalTrigger) {
	trigger.Cursors = map[string]int{}
	if !trigger.Replay {
		for _, id := range trigger.SourceJobIDs {
			if source := m.jobs[id]; source != nil && source.Watch != nil {
				trigger.Cursors[id] = source.Watch.SignalCount
			}
		}
	}
}

func jobSignalTriggerMatches(trigger *sdkJobSignalTrigger, event *sdkDetectorSignal) bool {
	if trigger == nil || event == nil || event.Time.Before(trigger.Since) || !slices.Contains(trigger.SourceJobIDs, event.JobID) || !slices.Contains(trigger.Types, event.Type) || event.ProjectID != trigger.ProjectID || event.ProjectPath != trigger.ProjectPath {
		return false
	}
	if len(trigger.Subjects) > 0 && !slices.Contains(trigger.Subjects, event.Subject) {
		return false
	}
	for _, predicate := range trigger.Predicates {
		if !commandwatch.MatchesData(predicate, event.Data) {
			return false
		}
	}
	return true
}

func (m *sdkJobs) scanDetectorSignals() {
	m.mu.Lock()
	defer m.mu.Unlock()
	var events []sdkDetectorSignal
	for _, job := range m.jobs {
		if job.ArchivedAt != nil || !job.Enabled || job.SignalTrigger == nil || job.Watch != nil {
			continue
		}
		if job.SignalReceipts >= maxDetectorSignals {
			job.SignalState = "receipt-capacity"
			_ = m.saveJobLocked(job)
			continue
		}
		if events == nil {
			events = m.detectorSignalsLocked()
		}
		if job.SignalTrigger.Cursors == nil {
			job.SignalTrigger.Cursors = map[string]int{}
		}
		cursorChanged := false
		processed := 0
		pending := 0
		for _, run := range m.runs {
			if run.JobID == job.ID && run.SignalReaction != nil && run.FinishedAt == nil {
				pending++
			}
		}
		for _, event := range events {
			if !slices.Contains(job.SignalTrigger.SourceJobIDs, event.JobID) || event.Sequence <= job.SignalTrigger.Cursors[event.JobID] {
				continue
			}
			if processed >= 64 {
				break
			}
			if pending >= 64 {
				job.SignalState = "queue-full"
				break // Durable facts remain available; retry when a slot opens.
			}
			if m.byChat[event.ChatID] == job.ID || !jobSignalTriggerMatches(job.SignalTrigger, &event) {
				job.SignalTrigger.Cursors[event.JobID] = event.Sequence
				cursorChanged = true
				processed++
				continue
			}
			runID := fmt.Sprintf("signal-%x", sha256.Sum256([]byte(job.SignalTrigger.ID+":"+event.ID)))
			if m.runs[runID] != nil {
				job.SignalTrigger.Cursors[event.JobID] = event.Sequence
				cursorChanged = true
				processed++
				continue
			}
			if _, err := os.Stat(filepath.Join(m.dir, "runs", runID+".json")); err == nil {
				job.SignalTrigger.Cursors[event.JobID] = event.Sequence
				cursorChanged = true
				processed++
				continue
			} else if !errors.Is(err, os.ErrNotExist) {
				break // Do not advance past an unreadable receipt.
			}
			run := m.newRunLocked(job, "signal", nil, "pending")
			delete(m.runs, run.ID)
			run.ID = runID
			run.SignalReaction = &sdkJobSignalReaction{SubscriptionID: job.SignalTrigger.ID, Event: event}
			m.appendLogLocked(run, "signal", "Matched explicit signal subscription "+job.SignalTrigger.ID+" for event "+event.ID)
			if err := m.saveRunLocked(run); err != nil {
				break // Preserve source order and leave this event pending.
			}
			m.runs[runID] = run
			job.SignalReceipts++
			job.SignalState = "subscribed"
			job.SignalTrigger.Cursors[event.JobID] = event.Sequence
			cursorChanged = true
			processed++
			pending++
			if job.SignalReceipts >= maxDetectorSignals {
				break
			}
		}
		if cursorChanged {
			_ = m.saveJobLocked(job)
		}
	}
}
