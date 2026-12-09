package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

type memoryDreamRun struct {
	Processor       *projectmemory.ProcessorMetadata `json:"processor,omitempty"`
	ConfiguredModel string                           `json:"configuredModel,omitempty"`
	ID              string                           `json:"id"`
	At              time.Time                        `json:"at"`
	FinishedAt      time.Time                        `json:"finishedAt,omitempty"`
	Status          string                           `json:"status"`
	Error           string                           `json:"error,omitempty"`
	Diff            projectmemory.DreamProposal      `json:"diff"`
	Revision        uint64                           `json:"revision,omitempty"`
}

type memoryDreamState struct {
	Enabled       bool             `json:"enabled"`
	Provider      string           `json:"provider"`
	IntervalHours int              `json:"intervalHours"`
	Next          time.Time        `json:"next"`
	Runs          []memoryDreamRun `json:"runs"`
}

func (h *sdkChatHost) dreamPath(project string) string {
	return filepath.Join(h.dir, "project-memory", project, "dream.json")
}

func (h *sdkChatHost) readDream(project string) (memoryDreamState, error) {
	state := memoryDreamState{Runs: []memoryDreamRun{}}
	data, err := os.ReadFile(h.dreamPath(project))
	if errors.Is(err, fs.ErrNotExist) {
		return state, nil
	}
	if err != nil {
		return state, err
	}
	err = json.Unmarshal(data, &state)
	if err == nil && !h.memoryDreamActive[project] {
		changed := false
		for i := range state.Runs {
			if state.Runs[i].Status == "running" {
				state.Runs[i].Status, state.Runs[i].Error = "interrupted", "The server stopped before a proposal was recorded. Run dreaming again to create a new proposal."
				changed = true
			}
		}
		if changed {
			err = writeJobFile(h.dreamPath(project), state)
		}
	}
	return state, err
}

// Caller holds h.mu. Admission is durable before the model starts; execution
// and snapshot reads do not hold the foreground chat lock.
func (h *sdkChatHost) runDream(project string, state *memoryDreamState, now time.Time, selection memoryProcessorSelection) error {
	h.goalDispatch.mu.Lock()
	defer h.goalDispatch.mu.Unlock()
	if h.goalDispatch.closed || h.memoryDreamActive[project] || len(h.memoryDreamActive) >= 2 || h.goalDispatch.ctx.Err() != nil {
		return projectmemory.ErrConflict
	}
	run := memoryDreamRun{ID: sdkID(), At: now, Status: "running", ConfiguredModel: selection.Model, Processor: &projectmemory.ProcessorMetadata{Harness: selection.Harness, Provider: selection.Provider, Effort: selection.Effort}}
	if err := memoryProcessorCapability(selection); err != nil {
		run.Status, run.Error = "blocked-default-capability", err.Error()
	}
	state.Runs = append([]memoryDreamRun{run}, state.Runs...)
	state.Runs = state.Runs[:min(len(state.Runs), 16)]
	if err := writeJobFile(h.dreamPath(project), state); err != nil {
		return err
	}
	if run.Status != "running" {
		return nil
	}
	if h.memoryDreamActive == nil {
		h.memoryDreamActive = make(map[string]bool)
	}
	h.memoryDreamActive[project] = true
	h.goalDispatch.wg.Add(1)
	go h.executeMemoryDream(project, run, selection)
	return nil
}

func (h *sdkChatHost) executeMemoryDream(project string, run memoryDreamRun, selection memoryProcessorSelection) {
	defer h.goalDispatch.wg.Done()
	store := h.memoryStore()
	lens, err := store.ReadCaptureSettings(project, 0)
	var pages map[string]string
	var revision uint64
	if err == nil {
		revision, pages, err = store.DreamSnapshot(project)
	}
	if errors.Is(err, fs.ErrNotExist) || err == nil && len(pages) == 0 {
		run.Status = "no-change"
		err = nil
	} else if err == nil {
		var payload []byte
		payload, err = json.Marshal(map[string]any{"lens": lens.Lens, "pages": pages, "baseRevision": revision})
		if err == nil && len(payload) > 192<<10 {
			err = errors.New("dream snapshot exceeds processing bound")
		}
		h.mu.Lock()
		current, readErr := h.readDream(project)
		currentLens, policyErr := store.ReadCaptureSettings(project, 0)
		// Dreaming has its own consent. The capture cache intentionally omits
		// capture-disabled projects, whose existing knowledge can still be reviewed.
		allowed := readErr == nil && policyErr == nil && h.projects[project] != nil && current.Enabled && current.Provider == "default" && currentLens.Revision == lens.Revision
		h.mu.Unlock()
		if !allowed {
			err = errors.New("dream policy changed before processing")
		}
		if err == nil {
			cwd := filepath.Join(h.dir, "memory-processor")
			err = os.MkdirAll(cwd, 0700)
			if err == nil {
				ctx, cancel := context.WithTimeout(h.goalDispatch.ctx, 90*time.Second)
				var result memoryProcessorResult
				result, err = h.processMemory(ctx, selection, "dream", cwd, payload)
				cancel()
				if err == nil {
					run.Processor.Model = result.Model
					run.Diff, err = projectmemory.ModelDreamProposal(project, run.ID, revision, lens, *run.Processor, pages, result.Output)
				}
			}
		}
		if err == nil {
			run.Status = "ready"
			if len(run.Diff.Edits) == 0 {
				run.Status = "no-change"
			}
		}
	}
	if err != nil {
		run.Status, run.Error = "failed", err.Error()
	}
	run.FinishedAt = time.Now().UTC()
	h.mu.Lock()
	defer h.mu.Unlock()
	state, readErr := h.readDream(project)
	delete(h.memoryDreamActive, project)
	if readErr != nil || h.projects[project] == nil {
		return
	}
	currentLens, policyErr := store.ReadCaptureSettings(project, 0)
	if policyErr != nil || !state.Enabled || state.Provider != "default" || currentLens.Revision != lens.Revision {
		run.Status, run.Error = "cancelled-policy-change", "Dream settings or lens changed; the result was discarded."
		run.Diff = projectmemory.DreamProposal{}
	}
	for i := range state.Runs {
		if state.Runs[i].ID == run.ID {
			state.Runs[i] = run
			break
		}
	}
	if err := writeJobFile(h.dreamPath(project), state); err != nil {
		log.Printf("save dream completion %s: %v", run.ID, err)
	}
}

func (h *sdkChatHost) tickDreams(now time.Time) {
	h.mu.Lock()
	projects := make([]string, 0, len(h.projects))
	for project := range h.projects {
		projects = append(projects, project)
	}
	h.mu.Unlock()
	for _, project := range projects {
		if h.memoryDefault == nil {
			continue
		}
		selection := h.memoryDefault()
		h.mu.Lock()
		state, err := h.readDream(project)
		if err == nil && h.projects[project] != nil && state.Enabled && state.Provider == "default" && !h.memoryDreamActive[project] &&
			state.IntervalHours > 0 && !state.Next.After(now) {
			err = h.runDream(project, &state, now, selection)
			if err == nil {
				state.Next = now.Add(time.Duration(state.IntervalHours) * time.Hour)
				err = writeJobFile(h.dreamPath(project), state)
			}
		}
		h.mu.Unlock()
		if err != nil {
			log.Printf("dream scheduling for project %s: %v", project, err)
		}
	}
}

func (s *Server) handleSDKMemoryDream(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "dreaming requires a human browser", http.StatusForbidden)
		return
	}
	h, project := s.sdkChats, r.PathValue("id")
	selection := s.memoryDefaultSelection()
	if !projectmemory.ValidIdentity(project) {
		http.NotFound(w, r)
		return
	}
	var request struct {
		Action        string `json:"action"`
		RunID         string `json:"runId"`
		Enabled       bool   `json:"enabled"`
		Provider      string `json:"provider"`
		IntervalHours int    `json:"intervalHours"`
	}
	if r.Method == http.MethodPost {
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&request) != nil || decoder.Decode(new(any)) != io.EOF {
			http.Error(w, "invalid dream request", http.StatusBadRequest)
			return
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.projects[project] == nil {
		http.NotFound(w, r)
		return
	}
	state, err := h.readDream(project)
	if err != nil {
		http.Error(w, "could not read dream history", http.StatusInternalServerError)
		return
	}
	now := time.Now().UTC()
	if r.Method == http.MethodPost {
		switch request.Action {
		case "configure":
			if request.Provider != "default" || request.IntervalHours < 0 || request.IntervalHours > 24*30 {
				http.Error(w, "select default AI processing and an interval from 0 to 720 hours", http.StatusBadRequest)
				return
			}
			state.Enabled, state.Provider, state.IntervalHours = request.Enabled, request.Provider, request.IntervalHours
			state.Next = now.Add(time.Duration(state.IntervalHours) * time.Hour)
		case "run":
			if !state.Enabled || state.Provider != "default" {
				http.Error(w, "enable dreaming with your default AI first", http.StatusConflict)
				return
			}
			err = h.runDream(project, &state, now, selection)
		case "promote", "rollback":
			index := slices.IndexFunc(state.Runs, func(run memoryDreamRun) bool { return run.ID == request.RunID })
			if index < 0 {
				http.NotFound(w, r)
				return
			}
			err = h.applyMemoryDream(project, &state.Runs[index], request.Action == "rollback")
		default:
			http.Error(w, "unknown dream action", http.StatusBadRequest)
			return
		}
		if err == nil {
			err = writeJobFile(h.dreamPath(project), state)
		}
		if errors.Is(err, projectmemory.ErrConflict) {
			http.Error(w, "the knowledge or lens revision changed", http.StatusConflict)
			return
		}
		if err != nil {
			http.Error(w, "could not save dream change", http.StatusInternalServerError)
			return
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, http.StatusOK, state)
}

func (h *sdkChatHost) applyMemoryDream(project string, run *memoryDreamRun, rollback bool) error {
	store := h.memoryStore()
	proposal := run.Diff
	cause, target := "dream", "promoted"
	if rollback {
		if run.Status != "promoted" {
			return projectmemory.ErrConflict
		}
		cause, target = "dream-rollback", "rolled-back"
		proposal.BaseRevision = run.Revision
		proposal.Edits = slices.Clone(proposal.Edits)
		for i := range proposal.Edits {
			edit := &proposal.Edits[i]
			edit.Before, edit.After = edit.After, edit.Before
		}
	} else if run.Status != "ready" {
		return projectmemory.ErrConflict
	}
	if change, err := store.KnowledgeChange(project, proposal.BaseRevision+1); err != nil {
		return err
	} else if change != nil && change.CauseID == run.ID && change.CauseType == cause {
		run.Status, run.Revision = target, change.Revision
		return nil
	}
	if !rollback {
		lens, err := store.ReadCaptureSettings(project, 0)
		if err != nil {
			return err
		}
		if lens.Revision != proposal.LensRevision {
			return projectmemory.ErrConflict
		}
	}
	revision, err := store.ApplyDream(project, run.ID, proposal, rollback)
	if err == nil {
		run.Status, run.Revision = target, revision
	}
	return err
}
