package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

type sdkPhoneNotificationFilter struct {
	PackageName   string `json:"packageName"`
	TitleContains string `json:"titleContains,omitempty"`
	TextContains  string `json:"textContains,omitempty"`
}
type sdkPhonePlace struct {
	Name         string   `json:"name"`
	Latitude     float64  `json:"latitude"`
	Longitude    float64  `json:"longitude"`
	RadiusMeters float64  `json:"radiusMeters"`
	Transitions  []string `json:"transitions"`
}
type sdkJobPhoneTrigger struct {
	Notification *sdkPhoneNotificationFilter `json:"notification,omitempty"`
	Location     *sdkPhonePlace              `json:"location,omitempty"`
	ID           string                      `json:"id"`
	Since        time.Time                   `json:"since"`
}
type sdkPhoneNotification struct {
	PackageName string `json:"packageName"`
	AppName     string `json:"appName"`
	Title       string `json:"title"`
	Text        string `json:"text"`
	Sender      string `json:"sender,omitempty"`
}
type sdkJobPhoneEvent struct {
	ID             string                `json:"id"`
	JobID          string                `json:"jobId"`
	SubscriptionID string                `json:"subscriptionId"`
	Type           string                `json:"type"`
	At             time.Time             `json:"at"`
	Notification   *sdkPhoneNotification `json:"notification,omitempty"`
	Location       *sdkPhonePlace        `json:"location,omitempty"`
}
type nativePhoneJobs struct {
	token  string
	mu     sync.Mutex
	status json.RawMessage
	seenAt time.Time
}

var phonePackageName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$`)

func validPhoneTrigger(trigger *sdkJobPhoneTrigger, available bool) error {
	if trigger == nil {
		return nil
	}
	if !available {
		return errors.New("phone triggers require the native Android app")
	}
	if trigger.Notification == nil && trigger.Location == nil {
		return errors.New("choose a phone event")
	}
	if n := trigger.Notification; n != nil {
		if !phonePackageName.MatchString(n.PackageName) || len(n.PackageName) > 255 || len(n.TitleContains) > 512 || len(n.TextContains) > 1024 {
			return errors.New("choose an app and bounded notification filters")
		}
	}
	if p := trigger.Location; p != nil {
		if strings.TrimSpace(p.Name) == "" || len(p.Name) > 160 || math.IsNaN(p.Latitude) || math.IsNaN(p.Longitude) || math.IsNaN(p.RadiusMeters) || p.Latitude < -90 || p.Latitude > 90 || p.Longitude < -180 || p.Longitude > 180 || p.RadiusMeters < 100 || p.RadiusMeters > 100000 {
			return errors.New("choose a place and a radius of 100–100000 metres")
		}
		if len(p.Transitions) == 0 || len(p.Transitions) > 2 {
			return errors.New("choose enter, leave, or both")
		}
		for _, v := range p.Transitions {
			if v != "enter" && v != "exit" {
				return errors.New("unknown location transition")
			}
		}
		if len(p.Transitions) == 2 && p.Transitions[0] == p.Transitions[1] {
			return errors.New("duplicate location transition")
		}
	}
	return nil
}
func phoneTriggerDefinition(trigger *sdkJobPhoneTrigger) *sdkJobPhoneTrigger {
	if trigger == nil {
		return nil
	}
	clone := *trigger
	clone.ID = ""
	clone.Since = time.Time{}
	return &clone
}
func samePhoneTrigger(a, b *sdkJobPhoneTrigger) bool {
	x, _ := json.Marshal(phoneTriggerDefinition(a))
	y, _ := json.Marshal(phoneTriggerDefinition(b))
	return string(x) == string(y)
}
func startPhoneTrigger(trigger *sdkJobPhoneTrigger) {
	if trigger != nil {
		trigger.ID = sdkID()
		trigger.Since = time.Now().UTC()
	}
}
func (m *sdkJobs) phoneJobCapacityLocked(target *sdkJob) error {
	if target.PhoneTrigger == nil || !target.Enabled || target.ArchivedAt != nil {
		return nil
	}
	if !m.phoneEnabled {
		return errors.New("phone triggers require the native Android app")
	}
	count := 1
	for _, job := range m.jobs {
		if job.ID != target.ID && job.PhoneTrigger != nil && job.Enabled && job.ArchivedAt == nil {
			count++
		}
	}
	if count > 100 {
		return errors.New("pause a phone Job before enabling another")
	}
	return nil
}
func phoneTriggerMatches(trigger *sdkJobPhoneTrigger, event *sdkJobPhoneEvent) bool {
	if trigger == nil || event == nil || trigger.ID != event.SubscriptionID || event.At.Before(trigger.Since) {
		return false
	}
	if event.Type == "notification.received" {
		f, n := trigger.Notification, event.Notification
		return f != nil && n != nil && f.PackageName == n.PackageName && strings.Contains(strings.ToLower(n.Title), strings.ToLower(f.TitleContains)) && strings.Contains(strings.ToLower(n.Text), strings.ToLower(f.TextContains))
	}
	return trigger.Location != nil && strings.HasPrefix(event.Type, "location.") && slices.Contains(trigger.Location.Transitions, strings.TrimPrefix(event.Type, "location."))
}

// Browser clients can read capabilities, but only the APK's private native
// collector can assert an OS event. The token is never returned to JavaScript.
func (s *Server) installPhoneJobs(token string, protect func(http.Handler) http.Handler) {
	if token != "" {
		s.phoneJobs = &nativePhoneJobs{token: token}
		if s.termux == nil {
			s.sdkJobs.phoneEnabled = true
		}
	}
	s.mux.Handle("GET /api/android/job-triggers", protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.phoneJobs == nil {
			nativeJSON(w, 200, map[string]bool{"available": false})
			return
		}
		s.phoneJobs.mu.Lock()
		status := slices.Clone(s.phoneJobs.status)
		seenAt := s.phoneJobs.seenAt
		s.phoneJobs.mu.Unlock()
		if len(status) == 0 {
			nativeJSON(w, 200, map[string]bool{"available": true, "connected": false})
			return
		}
		var observed map[string]json.RawMessage
		_ = json.Unmarshal(status, &observed)
		observed["connected"], _ = json.Marshal(time.Since(seenAt) < 30*time.Second)
		nativeJSON(w, 200, observed)
	})))
	if s.phoneJobs == nil {
		return
	}
	native := func(action string, handler http.HandlerFunc) http.Handler {
		return protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Chiso-Phone-Events")), []byte(s.phoneJobs.token)) != 1 {
				http.Error(w, "native collector required", 403)
				return
			}
			if s.termux != nil {
				body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256<<10))
				if err != nil {
					http.Error(w, "phone request exceeds bound", 400)
					return
				}
				value, err := s.termux.manager.PhoneJobs(r.Context(), action, body)
				if err != nil {
					http.Error(w, "Termux phone control unavailable", 503)
					return
				}
				nativeJSON(w, 200, value)
				return
			}
			handler(w, r)
		}))
	}
	s.mux.Handle("GET /api/android/job-triggers/config", native("config", s.handlePhoneJobConfig))
	s.mux.Handle("POST /api/android/job-triggers/status", native("status", s.handlePhoneJobStatus))
	s.mux.Handle("POST /api/android/job-triggers/events", native("events", s.handlePhoneJobEvent))
}

// Called before the Termux server starts accepting requests. Its public HTTP
// routes expose observation only; OS facts arrive solely through the paired RPC.
func (s *Server) EnableNativePhoneJobs() {
	s.phoneJobs = &nativePhoneJobs{}
	s.sdkJobs.phoneEnabled = true
}

type phoneControlResponse struct {
	header http.Header
	code   int
	body   bytes.Buffer
}

func (w *phoneControlResponse) Header() http.Header  { return w.header }
func (w *phoneControlResponse) WriteHeader(code int) { w.code = code }
func (w *phoneControlResponse) Write(body []byte) (int, error) {
	if w.code == 0 {
		w.code = 200
	}
	if w.body.Len()+len(body) > 512<<10 {
		return 0, errors.New("phone response exceeds bound")
	}
	return w.body.Write(body)
}
func (s *Server) NativePhoneJobControl(ctx context.Context, action string, body json.RawMessage) (json.RawMessage, error) {
	if s.phoneJobs == nil || !s.sdkJobs.phoneEnabled {
		return nil, errors.New("Phone control unavailable")
	}
	handlers := map[string]http.HandlerFunc{"config": s.handlePhoneJobConfig, "status": s.handlePhoneJobStatus, "events": s.handlePhoneJobEvent}
	handler := handlers[action]
	if handler == nil {
		return nil, errors.New("Unknown phone control")
	}
	r, _ := http.NewRequestWithContext(ctx, http.MethodPost, "http://localhost/phone-control", bytes.NewReader(body))
	w := &phoneControlResponse{header: make(http.Header)}
	handler(w, r)
	if w.code != 200 {
		return nil, fmt.Errorf("Phone control refused (%d)", w.code)
	}
	return json.RawMessage(w.body.Bytes()), nil
}
func (s *Server) handlePhoneJobConfig(w http.ResponseWriter, r *http.Request) {
	m := s.sdkJobs
	m.mu.Lock()
	type entry struct {
		JobID   string              `json:"jobId"`
		Trigger *sdkJobPhoneTrigger `json:"trigger"`
	}
	jobs := []entry{}
	running := false
	for _, job := range m.jobs {
		if active := m.runs[job.ActiveRunID]; active != nil && active.PhoneEvent != nil && active.FinishedAt == nil {
			running = true
		}
		if job.ArchivedAt == nil && job.Enabled && job.PhoneTrigger != nil {
			jobs = append(jobs, entry{job.ID, job.PhoneTrigger})
		}
	}
	m.mu.Unlock()
	slices.SortFunc(jobs, func(a, b entry) int { return strings.Compare(a.JobID, b.JobID) })
	nativeJSON(w, 200, map[string]any{"jobs": jobs, "running": running})
}
func (s *Server) handlePhoneJobStatus(w http.ResponseWriter, r *http.Request) {
	var status map[string]json.RawMessage
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&status) != nil || status == nil {
		http.Error(w, "invalid phone status", 400)
		return
	}
	// Status is observational; it cannot enable jobs or grant permissions.
	status["available"] = json.RawMessage("true")
	status["connected"] = json.RawMessage("true")
	status["observedAt"], _ = json.Marshal(time.Now().UTC())
	raw, _ := json.Marshal(status)
	s.phoneJobs.mu.Lock()
	s.phoneJobs.status = raw
	s.phoneJobs.seenAt = time.Now()
	s.phoneJobs.mu.Unlock()
	nativeJSON(w, 200, map[string]bool{"saved": true})
}
func (s *Server) handlePhoneJobEvent(w http.ResponseWriter, r *http.Request) {
	var event sdkJobPhoneEvent
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&event) != nil || len(event.ID) < 1 || len(event.ID) > 128 || len(event.JobID) < 1 || len(event.JobID) > 128 || len(event.SubscriptionID) < 1 || len(event.SubscriptionID) > 128 || event.At.IsZero() || event.At.After(time.Now().Add(time.Minute)) {
		http.Error(w, "invalid phone event", 400)
		return
	}
	if event.Type != "notification.received" && event.Type != "location.enter" && event.Type != "location.exit" {
		http.Error(w, "unknown phone event", 400)
		return
	}
	if n := event.Notification; n != nil && (len(n.PackageName) > 255 || len(n.AppName) > 256 || len(n.Title) > 2048 || len(n.Text) > 8192 || len(n.Sender)>512) {
		http.Error(w, "notification exceeds bound", 400)
		return
	}
	m := s.sdkJobs
	runID := fmt.Sprintf("phone-%x", sha256.Sum256([]byte(event.JobID+":"+event.SubscriptionID+":"+event.ID)))
	gate := m.admissionGate(event.JobID)
	gate.Lock()
	defer gate.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	if existing := m.runs[runID]; existing != nil {
		if !samePhoneEventFact(existing.PhoneEvent, &event) {
			http.Error(w, "phone event identity conflict", 409)
			return
		}
		nativeJSON(w, 200, map[string]string{"state": "accepted", "runId": runID})
		return
	}
	// A receipt survives in-memory history pruning and uncertain native HTTP
	// acknowledgements. Retrying this identity never sends a second input.
	if raw, err := os.ReadFile(filepath.Join(m.dir, "runs", runID+".json")); err == nil {
		var saved sdkJobRun
		if json.Unmarshal(raw, &saved) != nil || saved.PhoneEvent == nil {
			http.Error(w, "phone receipt unavailable", 503)
			return
		}
		if !samePhoneEventFact(saved.PhoneEvent, &event) {
			http.Error(w, "phone event identity conflict", 409)
			return
		}
		nativeJSON(w, 200, map[string]string{"state": "accepted", "runId": runID})
		return
	} else if !errors.Is(err, os.ErrNotExist) {
		http.Error(w, "phone receipt unavailable", 503)
		return
	}
	job := m.jobs[event.JobID]
	if job == nil {
		http.Error(w, "phone Job unavailable", 503)
		return
	}
	if job.ActiveRunID == runID || job.LastRunID == runID {
		http.Error(w, "phone receipt unavailable", 503)
		return
	}
	if job.ArchivedAt != nil || !job.Enabled || !phoneTriggerMatches(job.PhoneTrigger, &event) {
		nativeJSON(w, 200, map[string]string{"state": "ignored"})
		return
	}
	pending := 0
	for _, run := range m.runs {
		if run.JobID == job.ID && run.FinishedAt == nil {
			pending++
		}
	}
	if pending >= 64 {
		http.Error(w, "phone event queue full", 503)
		return
	}
	// Place metadata comes from the saved subscription, never the event body.
	event.Location = nil
	if strings.HasPrefix(event.Type, "location.") {
		place := *job.PhoneTrigger.Location
		event.Location = &place
		event.Notification = nil
	}
	run := m.newRunLocked(job, "phone", nil, "pending")
	delete(m.runs, run.ID)
	run.ID = runID
	run.PhoneEvent = &event
	m.appendLogLocked(run, "phone", "Matched phone event "+event.Type)
	if err := m.saveRunLocked(run); err != nil {
		http.Error(w, "could not save phone event", 503)
		return
	}
	m.runs[runID] = run
	nativeJSON(w, 200, map[string]string{"state": "accepted", "runId": runID})
}

func samePhoneEventFact(a, b *sdkJobPhoneEvent) bool {
	if a == nil || b == nil {
		return false
	}
	left, right := *a, *b
	left.Location = nil
	right.Location = nil
	x, _ := json.Marshal(left)
	y, _ := json.Marshal(right)
	return string(x) == string(y)
}
