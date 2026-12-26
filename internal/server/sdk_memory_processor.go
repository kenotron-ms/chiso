package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

// Memory processing follows the same app-level default choice as new Work and
// chats. This is a snapshot, not a per-project provider override.
type memoryProcessorSelection struct {
	ResolvedAt time.Time `json:"resolvedAt"`
	Harness    string    `json:"harness"`
	Provider   string    `json:"provider"`
	Model      string    `json:"model,omitempty"`
	Effort     string    `json:"effort,omitempty"`
}

func (s *Server) memoryDefaultSelection() memoryProcessorSelection {
	s.cfgMu.RLock()
	defer s.cfgMu.RUnlock()
	harness := s.cfg.AI.DefaultHarness
	if harness == "" {
		harness = "antigravity"
	}
	saved := s.cfg.AI.HarnessDefaults[harness]
	canonical := newChatHarness(harness)
	if canonical != harness && saved.Provider == "" && saved.Model == "" && saved.Effort == "" {
		saved = s.cfg.AI.HarnessDefaults[canonical]
	}
	harness = canonical
	provider := saved.Provider
	if provider == "" {
		switch harness {
		case "codex":
			provider = "openai"
		case "claude":
			provider = "anthropic"
		case "copilot":
			provider = "github"
		default:
			provider = "configured"
		}
	}
	return memoryProcessorSelection{Harness: harness, Provider: provider, Model: saved.Model, Effort: saved.Effort, ResolvedAt: time.Now().UTC()}
}

type memoryProcessorResult struct {
	Output projectmemory.LearningResult `json:"output"`
	Model  string                       `json:"model"`
}

// Every default chat harness can execute a single bounded memory-processing
// turn without changing project configuration.
func memoryProcessorCapability(selection memoryProcessorSelection) error {
	switch selection.Harness {
	case "codex":
		if selection.Provider != "openai" {
			return errors.New("the default provider does not match the qualified Codex connection")
		}
		return nil
	case "claude":
		if selection.Provider != "anthropic" {
			return errors.New("the default provider does not match the qualified Claude connection")
		}
		return nil
	case "copilot":
		if selection.Provider != "github" {
			return errors.New("the default provider does not match the qualified Copilot connection")
		}
		return nil
	case "crush", "antigravity", "opencode", "pi", "deepseek", "amplifier-unified":
		if selection.Provider != "configured" {
			return errors.New("the default provider does not match the configured AI connection")
		}
		return nil
	default:
		return errors.New("Your default AI does not support background memory processing yet. Choose a supported default in AI settings.")
	}
}

func (h *sdkChatHost) processMemory(ctx context.Context, selection memoryProcessorSelection, purpose, cwd string, payload []byte) (memoryProcessorResult, error) {
	if err := memoryProcessorCapability(selection); err != nil {
		return memoryProcessorResult{}, err
	}
	if purpose != "learn" && purpose != "dream" {
		return memoryProcessorResult{}, errors.New("memory processing purpose is not yet qualified")
	}
	raw, err := h.call(ctx, "process-memory", map[string]any{"harness": selection.Harness, "provider": selection.Provider, "model": selection.Model, "effort": selection.Effort, "purpose": purpose, "cwd": cwd, "content": string(payload)})
	if err != nil {
		return memoryProcessorResult{}, err
	}
	var result memoryProcessorResult
	if json.Unmarshal(raw, &result) != nil || strings.TrimSpace(result.Model) == "" {
		return result, errors.New("processor did not return model attribution and a proposal")
	}
	return result, nil
}

func (s *Server) handleSDKMemoryProcessor(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "memory processing status requires a human browser", http.StatusForbidden)
		return
	}
	project := r.PathValue("id")
	if !projectmemory.ValidIdentity(project) {
		http.NotFound(w, r)
		return
	}
	h := s.sdkChats
	h.mu.Lock()
	exists := h.projects[project] != nil
	h.mu.Unlock()
	if !exists {
		http.NotFound(w, r)
		return
	}
	settings, err := h.memoryStore().ReadCaptureSettings(project, 0)
	if err != nil {
		http.Error(w, "could not read processing policy", 500)
		return
	}
	selection := s.memoryDefaultSelection()
	saved, _, err := h.memoryStore().ReadLensCatalog(project)
	if err != nil {
		http.Error(w, "could not read saved KB lenses", 500)
		return
	}
	lenses := projectmemory.LensPresets()
	for _, custom := range saved {
		lenses = append(lenses, custom.Spec)
	}
	reason := ""
	if settings.Processor != "default" {
		reason = "Choose a lens and save Project memory settings to adopt default-AI processing."
	} else if err := memoryProcessorCapability(selection); err != nil {
		reason = err.Error()
	}
	entries, _ := os.ReadDir(filepath.Join(h.dir, "project-memory", project, "learning-runs"))
	type recent struct {
		name string
		at   time.Time
	}
	var candidates []recent
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		candidates = append(candidates, recent{at: info.ModTime(), name: entry.Name()})
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].at.After(candidates[j].at) })
	runs := make([]memoryLearningRun, 0, min(len(candidates), 16))
	for _, candidate := range candidates[:min(len(candidates), 16)] {
		data, err := os.ReadFile(filepath.Join(h.dir, "project-memory", project, "learning-runs", candidate.name))
		var run memoryLearningRun
		if err == nil && json.Unmarshal(data, &run) == nil {
			runs = append(runs, run)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, 200, map[string]any{"defaultAI": selection, "lenses": lenses, "adopted": settings.Processor == "default", "learningQualified": memoryProcessorCapability(selection) == nil, "dreamingQualified": memoryProcessorCapability(selection) == nil, "reason": reason, "runs": runs})
}
