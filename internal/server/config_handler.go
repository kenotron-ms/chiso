package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"

	chisocfg "github.com/kenotron-ms/chiso/internal/config"
)

// handleGetConfig returns the current resolved configuration as JSON.
// AuthMiddleware protects this route at mux registration.
func (s *Server) handleGetConfig(w http.ResponseWriter, r *http.Request) {
	s.cfgMu.RLock()
	cfg := s.cfg
	s.cfgMu.RUnlock()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(cfg) //nolint:errcheck
}

// handlePatchConfig acknowledges only a validated, persisted, read-back-verified
// update. AuthMiddleware protects this route at mux registration.
func (s *Server) handlePatchConfig(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "changes: cannot read request: "+err.Error(), http.StatusBadRequest)
		return
	}
	patch, err := chisocfg.ParsePatch(data)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// Serialize the entire read/merge/write/verify/publish operation, including
	// broadcasts, so concurrent updates cannot overwrite or publish out of order.
	s.cfgMu.Lock()
	defer s.cfgMu.Unlock()
	if _, err := patch.Apply(s.cfg); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	var expectedDefault *string
	if r.Header.Get("X-Chiso-Onboarding") == "1" {
		// A first-run retry must never reselect a default after another client
		// has completed setup. Normal preference writes keep their usual path.
		if s.cfg.AI.OnboardingCompleted {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-Chiso-Onboarding-Outcome", "retained")
			json.NewEncoder(w).Encode(s.cfg) //nolint:errcheck
			return
		}
		before := r.Header.Get("X-Chiso-Expected-Default")
		expectedDefault = &before
	}
	persisted, err := s.persistConfigPatchLocked(patch, expectedDefault)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(persisted) //nolint:errcheck
}

// Caller holds cfgMu through persistence and publication. Favorite setup uses
// the same verified partial-write path as ordinary settings changes.
func (s *Server) persistConfigPatchLocked(patch chisocfg.Patch, expectedDefault *string) (chisocfg.Config, error) {
	if s.configPath == "" {
		return chisocfg.Config{}, fmt.Errorf("%s: persistence unavailable; no config path configured", patch)
	}
	// Read the latest disk config to preserve owner edits, including lane policy
	// when it is omitted. Explicit lane changes are applied AFTER this read.
	base, malformed, err := chisocfg.LoadStrictServer(s.configPath)
	if err != nil || malformed {
		return chisocfg.Config{}, fmt.Errorf("%s: cannot update unreadable config file", patch)
	}
	if nativeProviderOnly() {
		base.AI.DefaultHarness = "crush"
	}
	if expectedDefault != nil && (s.cfg.AI.DefaultHarness != *expectedDefault || base.AI.DefaultHarness != *expectedDefault) {
		return chisocfg.Config{}, fmt.Errorf("Default agent changed while setup was running")
	}
	newCfg, err := patch.Apply(base)
	if err != nil {
		return chisocfg.Config{}, err
	}
	if err := chisocfg.Write(s.configPath, newCfg); err != nil {
		return chisocfg.Config{}, fmt.Errorf("%s: persistence failed: %v", patch, err)
	}
	// LoadStrictServer treats a missing file as defaults. Check existence too:
	// disappearance must not pass verification merely by matching a default.
	if _, err := os.Stat(s.configPath); err != nil {
		return chisocfg.Config{}, fmt.Errorf("%s: write verification failed: %v", patch, err)
	}
	persisted, malformed, err := chisocfg.LoadStrictServer(s.configPath)
	if err != nil || malformed {
		return chisocfg.Config{}, fmt.Errorf("%s: write verification failed: unreadable config file", patch)
	}
	if err := patch.Verify(persisted); err != nil {
		return chisocfg.Config{}, fmt.Errorf("write verification failed: %w", err)
	}
	if s.agentLibrary != nil {
		for _, d := range libraryAgents {
			if s.cfg.AI.HarnessDefaults[d.ID] != persisted.AI.HarnessDefaults[d.ID] {
				select {
				case s.agentLibrary.wake <- d.ID:
				default:
				}
			}
		}
	}
	// Listener and origin settings are resolved once at startup, including CLI
	// overrides. A preference save must neither drop those overrides nor apply
	// a file-only server change to the running listener. Keep the disk settings
	// for the next start and publish the current server's effective settings.
	persisted.Server = s.cfg.Server
	s.cfg = persisted
	s.hub.BroadcastConfig(s.cfg)
	return persisted, nil
}
