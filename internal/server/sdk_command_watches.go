package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/commandwatch"
	"github.com/kenotron-ms/chiso/internal/prwatch"
)

func (s *Server) handleSDKCommandWatchCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClientRef  string                  `json:"clientRef"`
		ChatID     string                  `json:"chatId"`
		Name       string                  `json:"name"`
		Definition commandwatch.Definition `json:"definition"`
		Enabled    *bool                   `json:"enabled,omitempty"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 32769))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil {
		http.Error(w, "invalid command watch JSON", 400)
		return
	}
	if strings.TrimSpace(req.ClientRef) == "" || len(req.ClientRef) > 128 {
		http.Error(w, "clientRef is required (at most 128 characters)", 400)
		return
	}
	if err := req.Definition.Validate(); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if req.Name == "" {
		req.Name = "Command output watch"
	}
	if len([]rune(req.Name)) > 100 {
		http.Error(w, "name is too long", 400)
		return
	}
	raw, _ := json.Marshal(req)
	hash := fmt.Sprintf("%x", sha256.Sum256(raw))
	m := s.sdkJobs
	// Hold chat then Jobs, the same order as alert admission, to avoid admitting
	// creation against a chat archived between validation and persistence.
	m.chats.mu.Lock()
	defer m.chats.mu.Unlock()
	chat := m.chats.chats[req.ChatID]
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, job := range m.jobs {
		if job.CreateClientRef == req.ClientRef {
			if job.CreateHash != hash {
				http.Error(w, "clientRef belongs to another definition", 409)
				return
			}
			writeSDKJSON(w, 200, job)
			return
		}
	}
	if chat == nil || chat.Archived {
		http.Error(w, "target chat is missing or archived", 404)
		return
	}
	now := time.Now().UTC()
	enabled := req.Enabled == nil || *req.Enabled
	semantics := "once"
	if req.Definition.Continuous {
		semantics = "continuous"
	}
	condition := "Projected output changes"
	if req.Definition.Mode == "match" {
		condition = "Condition matches"
	}
	watch := &sdkPRWatch{Version: 1, Command: &req.Definition, ExecutionDirectory: chat.ProjectPath, CredentialContext: "Selected machine's server OS user and existing CLI login; no credential override", Condition: req.Definition.Mode, State: "pending", ExpiresAt: now.Add(7 * 24 * time.Hour)}
	job := &sdkJob{ID: sdkID(), CreateClientRef: req.ClientRef, CreateHash: hash, ChatID: chat.ID, Name: req.Name, Brief: condition, Revision: 1, ScheduleLabel: condition + " · " + semantics, Timezone: "UTC", Enabled: enabled, CreatedAt: now, UpdatedAt: now, Watch: watch}
	if enabled {
		job.NextRun = now
	}
	watch.ProjectID = chat.WorkspaceID
	if a := req.Definition.Artifact; a != nil {
		path := m.commandArtifactPath(job.ID, a)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			http.Error(w, "could not prepare artifact directory", 500)
			return
		}
		if err := atomicfile.Write(path, []byte(a.Source), 0600); err != nil {
			http.Error(w, "could not persist owned artifact", 500)
			return
		}
	}
	if err := m.saveJobLocked(job); err != nil {
		http.Error(w, "could not persist watch", 500)
		return
	}
	m.jobs[job.ID] = job
	writeSDKJSON(w, 201, job)
}

func (m *sdkJobs) commandArtifactPath(id string, a *commandwatch.Artifact) string {
	return filepath.Join(m.dir, "artifacts", id, fmt.Sprintf("v%d-%s-%s", a.Version, a.SHA256, a.Name))
}
func (m *sdkJobs) resolveCommandArtifact(id string, d commandwatch.Definition) (commandwatch.Definition, error) {
	if d.Artifact == nil {
		return d, nil
	}
	path := m.commandArtifactPath(id, d.Artifact)
	f, err := os.Open(path)
	if err != nil {
		return d, errors.New("owned detector artifact is unavailable")
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 16385))
	if err != nil || !bytes.Equal(raw, []byte(d.Artifact.Source)) || fmt.Sprintf("%x", sha256.Sum256(raw)) != d.Artifact.SHA256 {
		return d, errors.New("owned detector artifact failed content hash verification")
	}
	d.Observer.Args = append([]string(nil), d.Observer.Args...)
	for i, a := range d.Observer.Args {
		if a == "{{artifact}}" {
			d.Observer.Args[i] = path
		}
	}
	return d, nil
}

// Runs inside the existing watch admission/concurrency slot. Only this observer
// differs from PR watches; pause/archive and chat event delivery share authority.
func (m *sdkJobs) pollCommandWatch(ctx context.Context, id, runID string, snapshot sdkPRWatch, revision int) {
	d := *snapshot.Command
	var sample commandwatch.Sample
	var observeErr error
	if snapshot.Alert == nil && len(snapshot.SignalOutbox) == 0 {
		if d.EmitsSignals() {
			m.mu.Lock()
			chatID := ""
			if job := m.jobs[id]; job != nil {
				chatID = job.ChatID
			}
			m.mu.Unlock()
			m.chats.mu.Lock()
			chat := m.chats.chats[chatID]
			allowed := chat != nil && !chat.Archived && chat.WorkspaceID == snapshot.ProjectID && chat.ProjectPath == snapshot.ExecutionDirectory
			m.chats.mu.Unlock()
			if !allowed {
				observeErr = errors.New("detector source chat or project scope changed")
			}
		}
		if observeErr == nil {
			observeErr = m.reserveWatchRequest(id)
		}
		if observeErr == nil {
			var execution commandwatch.Definition
			execution, observeErr = m.resolveCommandArtifact(id, d)
			if observeErr == nil {
				var checkpoint json.RawMessage
				if snapshot.CommandState.Baseline != nil {
					checkpoint = snapshot.CommandState.Baseline.Checkpoint
				}
				sample, observeErr = commandwatch.Observe(ctx, execution, snapshot.ExecutionDirectory, checkpoint)
			}
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	job := m.jobs[id]
	if job == nil || job.Watch == nil {
		return
	}
	finish := func(status, summary string) {
		if run := m.runs[runID]; run != nil {
			m.finishLocked(job, run, status, summary)
		}
	}
	if job.ArchivedAt != nil || !job.Enabled || job.Revision != revision {
		finish("skipped", "Watch lifecycle changed during check")
		return
	}
	watch := job.Watch
	now := time.Now().UTC()
	next := time.Duration(d.IntervalSeconds) * time.Second
	if snapshot.Alert == nil && len(snapshot.SignalOutbox) == 0 {
		if observeErr == nil {
			observeErr = m.stageDetectorSignalsLocked(job, runID, sample)
		}
		watch.Checks++
		if observeErr != nil {
			watch.Errors++
			watch.State = "retrying"
			watch.CommandState.LastError = observeErr.Error()
			next = max(next, time.Duration(30*(1<<min(watch.Errors, 4)))*time.Second)
			// Shared provider cooldowns also gate command observers. Persist the
			// actual reservation retry time rather than waking before Retry-After.
			var budgetError *prwatch.ProviderError
			if errors.As(observeErr, &budgetError) && budgetError.RetryAt.After(now) {
				next = max(next, budgetError.RetryAt.Sub(now))
			}
			// Baseline, matched state and sequence remain untouched on unknown/error.
		} else {
			watch.Errors = 0
			previous := watch.CommandState.Baseline
			triggered := commandwatch.Advance(d, &watch.CommandState, sample)
			watch.State = "watching"
			if previous == nil {
				watch.State = "baseline"
			} else if previous.Digest == sample.Digest {
				watch.Unchanged++
			} else {
				watch.Unchanged = 0
			}
			if d.Mode == "match" && sample.Matched {
				watch.State = "matched"
			}
			if triggered && d.EmitsAlerts() {
				summary := fmt.Sprintf("%s: %s (observed %s).", job.Name, job.Brief, sample.At.Format(time.RFC3339))
				watch.Alert = &sdkWatchAlert{ID: fmt.Sprintf("watch:%s:transition:%d", id, watch.CommandState.Sequence), WatchID: id, Condition: d.Mode, TargetChatID: job.ChatID, CommandSample: &sample, Summary: summary}
				watch.Alert.Observation.At = sample.At
				watch.State = "delivering"
			}
			// Commit every good checkpoint with its bounded signal outbox before
			// publishing facts, even when no informational alert was triggered.
			if err := m.saveJobLocked(job); err != nil {
				*watch = snapshot
				job.NextRun = now.Add(time.Minute)
				finish("failed", "Could not journal command observation and signals")
				return
			}
		}
	}
	if err := m.drainDetectorSignalsLocked(job); err != nil {
		watch.State = "signal-pending"
		job.NextRun = now.Add(time.Minute)
		finish("failed", "Signal outbox remains durable; journal delivery will retry")
		return
	}
	if watch.Alert != nil && watch.Alert.DeliveredAt == nil {
		state, err := m.deliverWatchAlertLocked(job, revision)
		watch.State = state
		if err != nil {
			next = time.Minute
		} else if state == "undeliverable" {
			job.Enabled = false
		} else if state == "delivered" {
			if d.Continuous {
				watch.Alert = nil
				watch.State = "watching"
			} else {
				job.Enabled = false
			}
		}
	}
	job.NextRun = time.Time{}
	if job.Enabled {
		job.NextRun = now.Add(next + time.Duration(rand.IntN(5000))*time.Millisecond)
		if watch.Alert == nil && job.NextRun.After(watch.ExpiresAt) {
			job.NextRun = watch.ExpiresAt
		}
	}
	job.UpdatedAt = now
	if err := m.saveJobLocked(job); err != nil {
		finish("failed", "Could not persist command watch result")
		return
	}
	if observeErr != nil {
		finish("failed", watch.CommandState.LastError)
	} else {
		finish("succeeded", watch.State)
	}
}
