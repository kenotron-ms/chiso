package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/commandwatch"
)

const maxDetectorSignals = 2000

// Keep externally supplied JSON compact at every persistence boundary. Pretty
// printing nested data can expand a bounded detector result far beyond its
// input budget, and must not make accepted facts unreadable after restart.
func durableSignalJSON(path string, value any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return atomicfile.Write(path, raw, 0600)
}

// Only the four candidate fields originate in detector output. All other
// fields are assigned by this host from the admitted watch and subprocess run.
type sdkDetectorSignal struct {
	SpecVersion     string          `json:"specversion"`
	ID              string          `json:"id"`
	Source          string          `json:"source"`
	Type            string          `json:"type"`
	Subject         string          `json:"subject"`
	Time            time.Time       `json:"time"`
	DataContentType string          `json:"datacontenttype"`
	Data            json.RawMessage `json:"data"`
	JobID           string          `json:"jobid"`
	ChatID          string          `json:"chatid"`
	ProjectID       string          `json:"projectid"`
	ProjectPath     string          `json:"projectpath"`
	RunID           string          `json:"runid"`
	DetectorVersion int             `json:"detectorversion"`
	DetectorSHA256  string          `json:"detectorsha256"`
	Sequence        int             `json:"sequence"`
	OccurrenceID    string          `json:"occurrenceid"`
}

// Keep the browser's inspection text lossless, independently of its ordinary
// JSON number representation. This is presentation metadata outside the signal
// envelope; matching, journal identity and agent context use the original fact.
func detectorSignalInspectionJSON(event *sdkDetectorSignal) string {
	if event == nil {
		return ""
	}
	raw, err := json.Marshal(event)
	if err != nil {
		return ""
	}
	var formatted bytes.Buffer
	if json.Indent(&formatted, raw, "", "  ") != nil {
		return string(raw)
	}
	return formatted.String()
}

func (m *sdkJobs) detectorSignalPath(event sdkDetectorSignal) string {
	return filepath.Join(m.dir, "signals", event.JobID, event.ID+".json")
}

func (m *sdkJobs) loadDetectorSignals() {
	m.signals = map[string]sdkDetectorSignal{}
	for _, job := range m.jobs {
		if job.Watch == nil || job.Watch.Command == nil || !job.Watch.Command.EmitsSignals() {
			continue
		}
		entries, err := os.ReadDir(filepath.Join(m.dir, "signals", job.ID))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			job.Enabled = false
			job.Watch.State = "signal-journal-unavailable"
			log.Printf("detector %s: signal journal unavailable: %v", job.ID, err)
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
				continue
			}
			var event sdkDetectorSignal
			raw, readErr := os.ReadFile(filepath.Join(m.dir, "signals", job.ID, entry.Name()))
			if readErr != nil || len(raw) > 65536 || json.Unmarshal(raw, &event) != nil || event.JobID != job.ID || entry.Name() != event.ID+".json" || event.Sequence < 1 || event.Sequence > maxDetectorSignals {
				job.Enabled = false
				job.Watch.State = "signal-journal-invalid"
				log.Printf("detector %s: invalid signal journal record %s", job.ID, entry.Name())
				continue
			}
			m.signals[event.ID] = event
		}
	}
}

func sameSignalFact(event sdkDetectorSignal, candidate commandwatch.SignalCandidate) bool {
	return event.OccurrenceID == candidate.ID && event.Type == candidate.Type && event.Subject == candidate.Subject && commandwatch.MatchesData(commandwatch.Predicate{Op: "equals", Value: candidate.Data}, event.Data)
}

// Caller holds m.mu. This prepares one bounded outbox; the caller must save it
// atomically with the successful checkpoint before publishing any of its facts.
func (m *sdkJobs) stageDetectorSignalsLocked(job *sdkJob, runID string, sample commandwatch.Sample) error {
	watch := job.Watch
	artifact := watch.Command.Artifact
	if artifact == nil || !watch.Command.EmitsSignals() {
		return nil
	}
	if len(watch.SignalOutbox) != 0 {
		return errors.New("previous signal outbox is still pending")
	}
	batch := make([]sdkDetectorSignal, 0, len(sample.Signals))
	for _, candidate := range sample.Signals {
		id := fmt.Sprintf("%x", sha256.Sum256([]byte(job.ID+":"+artifact.SHA256+":"+candidate.ID)))
		if existing, ok := m.signals[id]; ok {
			if !sameSignalFact(existing, candidate) {
				return errors.New("signal occurrence id was reused with different contents")
			}
			continue
		}
		batch = append(batch, sdkDetectorSignal{
			SpecVersion: "1.0", ID: id, Source: "urn:chiso:detector:" + job.ID + ":" + artifact.SHA256,
			Type: candidate.Type, Subject: candidate.Subject, Time: sample.At, DataContentType: "application/json", Data: candidate.Data,
			JobID: job.ID, ChatID: job.ChatID, ProjectID: watch.ProjectID, ProjectPath: watch.ExecutionDirectory, RunID: runID,
			DetectorVersion: artifact.Version, DetectorSHA256: artifact.SHA256,
			Sequence: watch.SignalCount + len(batch) + 1, OccurrenceID: candidate.ID,
		})
	}
	if watch.SignalCount+len(batch) > maxDetectorSignals {
		return errors.New("signal journal reached its 2000-event lifetime capacity; archive and explicitly revise the detector")
	}
	watch.SignalOutbox = batch
	watch.SignalCount += len(batch)
	if len(batch) > 0 {
		last := batch[len(batch)-1]
		watch.LastSignal = &last
	}
	return nil
}

// Retry only this durable outbox after a crash or lost acknowledgement. Never
// repeat the subprocess to reconstruct facts whose checkpoint already committed.
func (m *sdkJobs) drainDetectorSignalsLocked(job *sdkJob) error {
	watch := job.Watch
	if strings.HasPrefix(watch.State, "signal-journal-") {
		return errors.New("signal journal needs inspection before outbox recovery")
	}
	if len(watch.SignalOutbox) == 0 {
		return nil
	}
	for _, event := range watch.SignalOutbox {
		if existing, ok := m.signals[event.ID]; ok {
			if !sameSignalFact(existing, commandwatch.SignalCandidate{ID: event.OccurrenceID, Type: event.Type, Subject: event.Subject, Data: event.Data}) {
				return errors.New("persisted signal conflicts with committed outbox")
			}
			continue
		}
		if err := durableSignalJSON(m.detectorSignalPath(event), event); err != nil {
			return err
		}
		m.signals[event.ID] = event
	}
	previous := watch.SignalOutbox
	previousEnabled, previousState, previousNext := job.Enabled, watch.State, job.NextRun
	watch.SignalOutbox = nil
	if watch.Command.Delivery == "signals" && !watch.Command.Continuous {
		job.Enabled = false
		watch.State = "emitted"
		job.NextRun = time.Time{}
	} else if job.Enabled && job.ArchivedAt == nil {
		job.NextRun = time.Now().UTC().Add(time.Duration(watch.Command.IntervalSeconds) * time.Second)
		if watch.Alert != nil {
			job.NextRun = time.Now().UTC() // Finish its pending informational notice first.
		} else {
			watch.State = "watching"
		}
	} else {
		job.NextRun = time.Time{}
	}
	if err := m.saveJobLocked(job); err != nil {
		watch.SignalOutbox = previous
		job.Enabled, watch.State = previousEnabled, previousState
		job.NextRun = previousNext
		return err
	}
	return nil
}

// The Jobs lock protects the event snapshot and the future subscription scan;
// stable order ensures replay is deterministic across restart.
func (m *sdkJobs) detectorSignalsLocked() []sdkDetectorSignal {
	events := make([]sdkDetectorSignal, 0, len(m.signals))
	for _, event := range m.signals {
		events = append(events, event)
	}
	sort.Slice(events, func(i, j int) bool {
		if events[i].JobID == events[j].JobID {
			return events[i].Sequence < events[j].Sequence
		}
		return events[i].JobID < events[j].JobID
	})
	return events
}

func (m *sdkJobs) recoverDetectorOutboxes() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, job := range m.jobs {
		if job.Watch != nil && len(job.Watch.SignalOutbox) > 0 {
			if err := m.drainDetectorSignalsLocked(job); err != nil {
				log.Printf("detector %s: pending outbox: %v", job.ID, err)
			}
		}
	}
}

func (s *Server) handleSDKDetectorSignals(w http.ResponseWriter, r *http.Request) {
	after := 0
	if raw := r.URL.Query().Get("after_sequence"); raw != "" {
		var err error
		after, err = strconv.Atoi(raw)
		if err != nil || after < 0 || after > maxDetectorSignals {
			http.Error(w, "after_sequence must be 0–2000", 400)
			return
		}
	}
	m := s.sdkJobs
	m.mu.Lock()
	defer m.mu.Unlock()
	id := r.PathValue("id")
	job := m.jobs[id]
	if job == nil || job.Watch == nil || job.Watch.Command == nil || !job.Watch.Command.EmitsSignals() {
		http.Error(w, "signal detector Job not found", 404)
		return
	}
	rows := []sdkDetectorSignal{}
	for _, event := range m.detectorSignalsLocked() {
		if event.JobID == id && event.Sequence > after {
			rows = append(rows, event)
			if len(rows) == 100 {
				break
			}
		}
	}
	next := after
	if len(rows) > 0 {
		next = rows[len(rows)-1].Sequence
	}
	writeSDKJSON(w, 200, map[string]any{"signals": rows, "nextSequence": next, "retained": job.Watch.SignalCount, "capacity": maxDetectorSignals})
}
