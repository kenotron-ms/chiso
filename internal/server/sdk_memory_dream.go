package server

import (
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

	"github.com/kenotron-ms/muxterm/internal/projectmemory"
)

type memoryDreamRun struct {
	ID       string                      `json:"id"`
	At       time.Time                   `json:"at"`
	Status   string                      `json:"status"`
	Error    string                      `json:"error,omitempty"`
	Diff     projectmemory.DreamProposal `json:"diff"`
	Revision uint64                      `json:"revision,omitempty"`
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
	return state, err
}

func (h *sdkChatHost) runDream(project string, state *memoryDreamState, now time.Time) {
	run := memoryDreamRun{ID: sdkID(), At: now, Status: "ready"}
	store := h.memoryStore()
	lens, err := store.ReadCaptureSettings(project, 0)
	if err == nil {
		run.Diff, err = store.ProposeDream(project, lens)
	}
	switch {
	case errors.Is(err, fs.ErrNotExist):
		run.Status = "no-change"
	case err != nil:
		run.Status, run.Error = "failed", err.Error()
	case len(run.Diff.Edits) == 0:
		run.Status = "no-change"
	}
	state.Runs = append([]memoryDreamRun{run}, state.Runs...)
	state.Runs = state.Runs[:min(len(state.Runs), 16)]
}

func (h *sdkChatHost) tickDreams(now time.Time) {
	h.mu.Lock()
	projects := make([]string, 0, len(h.projects))
	for project := range h.projects {
		projects = append(projects, project)
	}
	h.mu.Unlock()
	for _, project := range projects {
		h.mu.Lock()
		state, err := h.readDream(project)
		if err == nil && h.projects[project] != nil && state.Enabled && state.Provider == "local" &&
			state.IntervalHours > 0 && !state.Next.After(now) {
			h.runDream(project, &state, now)
			state.Next = now.Add(time.Duration(state.IntervalHours) * time.Hour)
			err = writeJobFile(h.dreamPath(project), state)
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
			if request.Provider != "local" || request.IntervalHours < 0 || request.IntervalHours > 24*30 {
				http.Error(w, "select local processing and an interval from 0 to 720 hours", http.StatusBadRequest)
				return
			}
			state.Enabled, state.Provider, state.IntervalHours = request.Enabled, request.Provider, request.IntervalHours
			state.Next = now.Add(time.Duration(state.IntervalHours) * time.Hour)
		case "run":
			if !state.Enabled || state.Provider != "local" {
				http.Error(w, "enable local dreaming first", http.StatusConflict)
				return
			}
			h.runDream(project, &state, now)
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
