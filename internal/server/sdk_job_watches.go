package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/commandwatch"
	"github.com/kenotron-ms/chiso/internal/prwatch"
)

const sdkWatchCondition = "required_checks_success"

type sdkPRWatch struct {
	Version            int                      `json:"version,omitempty"`
	Command            *commandwatch.Definition `json:"command,omitempty"`
	CommandState       commandwatch.State       `json:"commandState,omitempty"`
	ExecutionDirectory string                   `json:"executionDirectory,omitempty"`
	CredentialContext  string                   `json:"credentialContext,omitempty"`
	Target             prwatch.Target           `json:"target"`
	SourceURL          string                   `json:"sourceUrl"`
	Condition          string                   `json:"condition"`
	State              string                   `json:"state"`
	Last               *prwatch.Observation     `json:"last,omitempty"`
	Checks             int                      `json:"checks"`
	Requests           int                      `json:"requests"`
	AgentInvocations   int                      `json:"agentInvocations"` // Always zero; watch dispatch cannot call an agent.
	Unchanged          int                      `json:"unchanged"`
	Errors             int                      `json:"errors"`
	ExpiresAt          time.Time                `json:"expiresAt"`
	Rules              prwatch.RulesCache       `json:"rulesCache,omitempty"`
	Alert              *sdkWatchAlert           `json:"alert,omitempty"`
	ProjectID          string                   `json:"projectId,omitempty"`
	SignalOutbox       []sdkDetectorSignal      `json:"signalOutbox,omitempty"`
	SignalCount        int                      `json:"signalCount,omitempty"`
	LastSignal         *sdkDetectorSignal       `json:"lastSignal,omitempty"`
}
type sdkWatchAlert struct {
	ID            string               `json:"id"`
	WatchID       string               `json:"watchId"`
	SourceURL     string               `json:"sourceUrl"`
	Condition     string               `json:"condition"`
	TargetChatID  string               `json:"targetChatId"`
	Observation   prwatch.Observation  `json:"observation"`
	DeliveredAt   *time.Time           `json:"deliveredAt,omitempty"`
	Receipt       string               `json:"receipt,omitempty"`
	CommandSample *commandwatch.Sample `json:"commandSample,omitempty"`
	Summary       string               `json:"summary,omitempty"`
}

// Keep a lossless display/edit representation alongside the structured config.
// Browser JSON numbers otherwise round before a user can inspect the condition.
func (watch sdkPRWatch) MarshalJSON() ([]byte, error) {
	type watchJSON sdkPRWatch
	value := ""
	if watch.Command != nil && watch.Command.Predicate != nil {
		predicate := watch.Command.Predicate
		if predicate.Op == "in" {
			raw, _ := json.Marshal(predicate.Values)
			value = string(raw)
		} else if predicate.Op != "exists" {
			value = string(predicate.Value)
		}
	}
	return json.Marshal(struct {
		watchJSON
		ConditionValueJSON string `json:"conditionValueJson,omitempty"`
		LastSignalJSON     string `json:"lastSignalJson,omitempty"`
	}{watchJSON(watch), value, detectorSignalInspectionJSON(watch.LastSignal)})
}

type sdkWatchProviderBudget struct {
	Window    time.Time `json:"window"`
	Used      int       `json:"used"`
	NotBefore time.Time `json:"notBefore"`
}

func (m *sdkJobs) loadWatchBudget() {
	m.watchInFlight = map[string]bool{}
	data, err := os.ReadFile(filepath.Join(m.dir, "watch-provider-budget.json"))
	if err == nil {
		_ = json.Unmarshal(data, &m.providerBudget)
	}
}
func durableWatchJSON(path string, value any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return atomicfile.Write(path, data, 0600)
}
func (m *sdkJobs) reserveWatchRequest(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	job := m.jobs[id]
	if job == nil || job.Watch == nil || job.ArchivedAt != nil || !job.Enabled {
		return errors.New("watch paused")
	}
	now := time.Now().UTC()
	budget := m.providerBudget
	if now.Before(budget.NotBefore) {
		return &prwatch.ProviderError{Kind: "provider cooldown", RetryAt: budget.NotBefore}
	}
	if now.Sub(budget.Window) >= time.Minute {
		budget.Window = now
		budget.Used = 0
	}
	if budget.Used >= 30 {
		return &prwatch.ProviderError{Kind: "shared request budget", RetryAt: budget.Window.Add(time.Minute)}
	}
	budget.Used++
	if err := durableWatchJSON(filepath.Join(m.dir, "watch-provider-budget.json"), budget); err != nil {
		return err
	}
	m.providerBudget = budget
	job.Watch.Requests++
	if err := m.saveJobLocked(job); err != nil {
		return err
	}
	return nil
}
func watchCredentials(ctx context.Context) (string, string, error) {
	base := "https://api.github.com"
	if fixture := os.Getenv("MUXTERM_WATCH_GITHUB_API_URL"); fixture != "" && os.Getenv("MUXTERM_DEV_INSTANCE") == "1" {
		u, err := url.Parse(fixture)
		if err != nil || u.Scheme != "http" || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost") || u.User != nil || u.RawQuery != "" {
			return "", "", errors.New("invalid development provider fixture")
		}
		return strings.TrimRight(fixture, "/"), "", nil
	}
	token := os.Getenv("GH_TOKEN")
	if token == "" {
		token = os.Getenv("GITHUB_TOKEN")
	}
	if token == "" {
		data, err := exec.CommandContext(ctx, "gh", "auth", "token", "--hostname", "github.com").Output()
		if err != nil {
			return "", "", &prwatch.ProviderError{Kind: "GitHub credentials unavailable", Terminal: true}
		}
		token = strings.TrimSpace(string(data))
	}
	if token == "" {
		return "", "", &prwatch.ProviderError{Kind: "GitHub credentials unavailable", Terminal: true}
	}
	return base, token, nil
}
func (s *Server) handleSDKPRWatchCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClientRef, ChatID, Name, PRURL, Condition string
		Enabled                                   *bool
	}
	if json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&req) != nil {
		http.Error(w, "invalid JSON", 400)
		return
	}
	req.ClientRef = strings.TrimSpace(req.ClientRef)
	if req.ClientRef == "" || len(req.ClientRef) > 128 {
		http.Error(w, "clientRef is required (at most 128 characters)", 400)
		return
	}
	target, err := prwatch.ParseTarget(req.PRURL)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if req.Condition == "" {
		req.Condition = sdkWatchCondition
	}
	if req.Condition != sdkWatchCondition {
		http.Error(w, "unsupported condition", 400)
		return
	}
	if req.Name == "" {
		req.Name = fmt.Sprintf("%s/%s #%d · tell me when green", target.Owner, target.Repo, target.Number)
	}
	if len([]rune(req.Name)) > 100 {
		http.Error(w, "name is too long", 400)
		return
	}
	data, _ := json.Marshal(req)
	hash := fmt.Sprintf("%x", sha256.Sum256(data))
	m := s.sdkJobs
	m.chats.mu.Lock()
	chat := m.chats.chats[req.ChatID]
	valid := chat != nil && !chat.Archived
	m.chats.mu.Unlock()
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
	if !valid {
		http.Error(w, "target chat is missing or archived", 404)
		return
	}
	now := time.Now().UTC()
	enabled := req.Enabled == nil || *req.Enabled
	watch := &sdkPRWatch{Target: target, SourceURL: target.URL(), Condition: sdkWatchCondition, State: "pending", ExpiresAt: now.Add(7 * 24 * time.Hour)}
	job := &sdkJob{ID: sdkID(), CreateClientRef: req.ClientRef, CreateHash: hash, ChatID: req.ChatID, Name: req.Name, Brief: "Tell me when the current PR head's required checks succeed", Revision: 1, ScheduleLabel: "When required checks succeed · once", Timezone: "UTC", Enabled: enabled, CreatedAt: now, UpdatedAt: now, Watch: watch}
	if enabled {
		job.NextRun = now
	}
	if err := m.saveJobLocked(job); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	m.jobs[job.ID] = job
	writeSDKJSON(w, 201, job)
}

// Watch definitions are immutable. Shared Jobs PATCH controls pause/resume and name.
func (m *sdkJobs) updateWatchLocked(w http.ResponseWriter, r *http.Request, job *sdkJob) {
	var req struct {
		Name    *string
		Enabled *bool
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 8192))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil {
		http.Error(w, "watch updates accept name and enabled only", 400)
		return
	}
	previous := *job
	if req.Name != nil {
		name := strings.TrimSpace(*req.Name)
		if name == "" || len([]rune(name)) > 100 {
			http.Error(w, "invalid name", 400)
			return
		}
		job.Name = name
	}
	if req.Enabled != nil {
		if *req.Enabled && strings.HasPrefix(job.Watch.State, "signal-journal-") {
			http.Error(w, "inspect and repair the detector signal journal before resuming", http.StatusConflict)
			return
		}
		if *req.Enabled && job.Watch.Alert == nil && (job.Watch.Checks >= 2000 || !time.Now().UTC().Before(job.Watch.ExpiresAt)) {
			http.Error(w, "watch budget exhausted; create a new watch to continue", http.StatusConflict)
			return
		}
		if *req.Enabled && (job.Watch.State == "emitted" || job.Watch.State == "delivered" || job.Watch.State == "undeliverable" || job.Watch.State == "closed" || job.Watch.State == "merged") {
			http.Error(w, "one-shot watch has ended; create a new watch", 409)
			return
		}
		job.Enabled = *req.Enabled
		job.NextRun = time.Time{}
		if job.Enabled {
			job.NextRun = time.Now().UTC()
		}
	}
	job.Revision++
	job.UpdatedAt = time.Now().UTC()
	if err := m.saveJobLocked(job); err != nil {
		*job = previous
		http.Error(w, err.Error(), 500)
		return
	}
	writeSDKJSON(w, 200, job)
}
func (m *sdkJobs) checkWatchNow(id, ref string) (*sdkJobRun, error) {
	m.mu.Lock()
	job := m.jobs[id]
	if job == nil {
		m.mu.Unlock()
		return nil, errors.New("watch is missing")
	}
	for _, run := range m.runs {
		if ref != "" && run.ClientRef == ref {
			copy := *run
			m.mu.Unlock()
			if copy.JobID != id || copy.Trigger != "manual" {
				return nil, errors.New("clientRef belongs to another job")
			}
			return &copy, nil
		}
	}
	if job.ArchivedAt != nil || !job.Enabled {
		m.mu.Unlock()
		return nil, errors.New("watch is paused or archived")
	}
	if m.watchInFlight[id] {
		m.mu.Unlock()
		return nil, errors.New("a check is already active")
	}
	now := time.Now().UTC()
	run := m.newRunLocked(job, "manual", nil, "queued")
	run.ClientRef = ref
	if err := m.saveRunLocked(run); err != nil {
		delete(m.runs, run.ID)
		m.mu.Unlock()
		return nil, err
	}
	if !m.admitWatchLocked(job, now) {
		m.finishLocked(job, run, "skipped", "Watch check not admitted (budget or concurrency limit)")
		copy := *run
		m.mu.Unlock()
		return &copy, nil
	}
	copy := *run
	m.dispatchWG.Add(1)
	ctx := m.ctx
	m.mu.Unlock()
	go func() { defer m.dispatchWG.Done(); m.pollWatch(ctx, id, run.ID) }()
	return &copy, nil
}
func (m *sdkJobs) admitWatchLocked(job *sdkJob, now time.Time) bool {
	if job.ArchivedAt != nil || !job.Enabled || job.Watch == nil || m.watchInFlight[job.ID] {
		return false
	}
	if job.Watch.Alert == nil && (job.Watch.Checks >= 2000 || !now.Before(job.Watch.ExpiresAt)) {
		job.Enabled = false
		job.NextRun = time.Time{}
		job.Watch.State = "budget-exhausted"
		_ = m.saveJobLocked(job)
		return false
	}
	if len(m.watchInFlight) >= 4 {
		return false
	}
	m.watchInFlight[job.ID] = true
	return true
}
func (m *sdkJobs) scheduleWatch(id string, now time.Time) {
	m.mu.Lock()
	job := m.jobs[id]
	if job == nil || job.NextRun.IsZero() || job.NextRun.After(now) || !m.admitWatchLocked(job, now) {
		m.mu.Unlock()
		return
	}
	m.dispatchWG.Add(1)
	ctx := m.ctx
	m.mu.Unlock()
	go func() { defer m.dispatchWG.Done(); m.pollWatch(ctx, id, "") }()
}
func (m *sdkJobs) pollWatch(parent context.Context, id, runID string) {
	defer func() { m.mu.Lock(); delete(m.watchInFlight, id); m.mu.Unlock() }()
	m.mu.Lock()
	job := m.jobs[id]
	watch := *job.Watch
	revision := job.Revision
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(parent, 50*time.Second)
	defer cancel()
	var observation prwatch.Observation
	var err error
	if watch.Command != nil {
		m.pollCommandWatch(parent, id, runID, watch, revision)
		return
	}
	if watch.Alert == nil {
		base, token, credentialErr := watchCredentials(ctx)
		err = credentialErr
		if err == nil {
			client := prwatch.Client{BaseURL: base, Token: token, BeforeRequest: func() error { return m.reserveWatchRequest(id) }}
			observation, err = client.Observe(ctx, watch.Target, &watch.Rules)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	job = m.jobs[id]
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
	now := time.Now().UTC()
	next := 30 * time.Second
	if watch.Alert == nil {
		job.Watch.Checks++
		job.Watch.Rules = watch.Rules
		if err != nil {
			job.Watch.Errors++
			job.Watch.State = "retrying"
			next = time.Duration(30*(1<<min(job.Watch.Errors, 4))) * time.Second
			var pe *prwatch.ProviderError
			if errors.As(err, &pe) {
				if pe.Terminal {
					job.Enabled = false
					job.Watch.State = "refused"
				}
				if pe.RetryAt.After(now) {
					next = max(next, pe.RetryAt.Sub(now))
					m.providerBudget.NotBefore = pe.RetryAt
					_ = durableWatchJSON(filepath.Join(m.dir, "watch-provider-budget.json"), m.providerBudget)
				}
			}
			observation = prwatch.Observation{State: job.Watch.State, Summary: err.Error(), At: now}
		} else {
			job.Watch.Errors = 0
			job.Watch.State = observation.State
			if job.Watch.Last != nil && job.Watch.Last.Head == observation.Head && job.Watch.Last.State == observation.State {
				job.Watch.Unchanged++
			} else {
				job.Watch.Unchanged = 0
			}
			next = time.Duration(30*(1<<min(job.Watch.Unchanged, 3))) * time.Second
			if observation.State == "closed" || observation.State == "merged" {
				job.Enabled = false
			}
		}
		job.Watch.Last = &observation
		if observation.State == "green" && err == nil {
			job.Watch.Alert = &sdkWatchAlert{ID: "watch:" + id + ":" + observation.Head, WatchID: id, SourceURL: watch.SourceURL, Condition: watch.Condition, TargetChatID: job.ChatID, Observation: observation}
			job.Watch.State = "delivering"
			// Journal the immutable decision before appending its chat event.
			if saveErr := m.saveJobLocked(job); saveErr != nil {
				job.Watch.Alert = nil
				job.NextRun = now.Add(time.Minute)
				finish("failed", "Could not journal alert")
				return
			}
		}
	}
	if job.Watch.Alert != nil && job.Watch.Alert.DeliveredAt == nil {
		state, deliveryErr := m.deliverWatchAlertLocked(job, revision)
		job.Watch.State = state
		if deliveryErr != nil {
			next = time.Minute
		} else if state == "delivered" || state == "undeliverable" {
			job.Enabled = false
		}
	}
	job.NextRun = time.Time{}
	if job.Enabled {
		job.NextRun = now.Add(next + time.Duration(rand.IntN(5000))*time.Millisecond)
		if job.Watch.Alert == nil && job.NextRun.After(job.Watch.ExpiresAt) {
			job.NextRun = job.Watch.ExpiresAt
		}
	}
	job.UpdatedAt = now
	if err := m.saveJobLocked(job); err != nil {
		finish("failed", "Could not persist watch result")
		return
	}
	summary := job.Watch.State
	if job.Watch.Last != nil {
		summary = job.Watch.Last.Summary
	}
	finish("succeeded", summary)
}

// Caller holds Jobs lock. Release it to acquire chat then Jobs in that order.
// Recheck lifecycle admission after both locks; watch delivery never calls appendEvent,
// invokes an agent, changes chat state, projects goals, or publishes steer input.
func (m *sdkJobs) deliverWatchAlertLocked(job *sdkJob, revision int) (string, error) {
	alert := job.Watch.Alert
	h := m.chats
	m.mu.Unlock()
	gate := m.admissionGate(job.ID)
	gate.Lock()
	h.mu.Lock()
	m.mu.Lock()
	defer gate.Unlock()
	defer h.mu.Unlock()
	if job.ArchivedAt != nil || !job.Enabled || job.Revision != revision || job.Watch.Alert != alert {
		return "delivery-deferred", errors.New("watch lifecycle changed")
	}
	chat := h.chats[alert.TargetChatID]
	if chat == nil {
		return "undeliverable", nil
	}
	if chat.Archived {
		return "target-archived", nil
	}
	raw, _ := json.Marshal(alert)
	text := fmt.Sprintf("Required checks succeeded for %s at head %s (observed %s).", alert.SourceURL, alert.Observation.Head, alert.Observation.At.Format(time.RFC3339))
	source, name := "github-pr-watch", "GitHub PR watch"
	if alert.CommandSample != nil {
		text = alert.Summary
		source = "command-watch"
		name = "Command watch"
	}
	event := sdkEvent{ID: alert.ID, SessionID: chat.ID, At: alert.Observation.At, Type: "watch.alert", Source: source, Name: name, Text: text, Raw: raw}
	if err := ensureSDKLine(filepath.Join(h.dir, chat.ID+".ndjson"), event.ID, event, false); err != nil {
		return "delivery-retrying", err
	}
	now := time.Now().UTC()
	alert.DeliveredAt = &now
	alert.Receipt = event.ID
	// The browser deduplicates by immutable event ID, including lost-ACK replay.
	for ch := range h.streams[chat.ID] {
		select {
		case ch <- event:
		default:
			close(ch)
			delete(h.streams[chat.ID], ch)
		}
	}
	return "delivered", nil
}

// Snapshots leave mutable watch pointers behind while list JSON is encoded.
func clonePRWatch(watch *sdkPRWatch) *sdkPRWatch {
	if watch == nil {
		return nil
	}
	snapshot := *watch
	if watch.Command != nil {
		raw, _ := json.Marshal(watch)
		_ = json.Unmarshal(raw, &snapshot)
		return &snapshot
	}
	snapshot.Rules.Body = append(json.RawMessage(nil), watch.Rules.Body...)
	if watch.Last != nil {
		last := *watch.Last
		last.Checks = append([]prwatch.Check(nil), watch.Last.Checks...)
		snapshot.Last = &last
	}
	if watch.Alert != nil {
		alert := *watch.Alert
		alert.Observation.Checks = append([]prwatch.Check(nil), watch.Alert.Observation.Checks...)
		snapshot.Alert = &alert
	}
	return &snapshot
}
