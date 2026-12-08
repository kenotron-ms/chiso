package server

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
	chisocfg "github.com/kenotron-ms/chiso/internal/config"
)

// One retained request owns default selection. Installation/auth keep their
// existing operation handles; dismissing their view never replays commands.
type libraryFavorite struct {
	ID              string    `json:"id"`
	Harness         string    `json:"harness"`
	State           string    `json:"state"`
	Stage           string    `json:"stage"`
	Operation       string    `json:"operation,omitempty"`
	PreviousDefault string    `json:"previousDefault"`
	Error           string    `json:"error,omitempty"`
	StartedAt       time.Time `json:"startedAt"`
}

func libraryFavoritePath() string { return filepath.Join(sdkDataDir(), "agent-favorite.json") }
func (l *agentLibrary) saveFavoriteLocked() error {
	data, err := json.Marshal(l.favorite)
	if err != nil {
		return err
	}
	return atomicfile.Write(libraryFavoritePath(), data, 0600)
}

func (s *Server) startLibraryFavorite(id string) error {
	l := s.agentLibrary
	l.favoriteMu.Lock()
	defer l.favoriteMu.Unlock()
	s.reconcileLibraryAgent(id, true)
	s.cfgMu.RLock()
	previous := s.cfg.AI.DefaultHarness
	s.cfgMu.RUnlock()
	l.mu.Lock()
	defer l.mu.Unlock()
	a := l.records[id]
	if a.Installation == "unknown" || a.Uncertainty != "" {
		return fmt.Errorf("Confirm installation before choosing this default")
	}
	if l.favorite != nil && l.favorite.State == "running" && l.favorite.Harness == id {
		return nil
	}
	before := l.favorite
	f := &libraryFavorite{ID: sdkID(), Harness: id, State: "running", Stage: "install", PreviousDefault: previous, StartedAt: time.Now().UTC()}
	l.favorite = f
	if err := l.saveFavoriteLocked(); err != nil {
		l.favorite = before
		return fmt.Errorf("Could not save default-agent setup: %w", err)
	}
	go s.runLibraryFavorite(l.ctx, f.ID)
	return nil
}

func (s *Server) recoverLibraryFavorite(ctx context.Context) {
	data, err := os.ReadFile(libraryFavoritePath())
	if err != nil {
		return
	}
	var f libraryFavorite
	if json.Unmarshal(data, &f) != nil || f.ID == "" {
		return
	}
	if _, ok := libraryDefinition(f.Harness); !ok {
		return
	}
	s.agentLibrary.mu.Lock()
	s.agentLibrary.favorite = &f
	s.agentLibrary.mu.Unlock()
	if f.State == "running" {
		go s.runLibraryFavorite(ctx, f.ID)
	}
}

func (s *Server) failLibraryFavorite(requestID, message string) {
	l := s.agentLibrary
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.favorite == nil || l.favorite.ID != requestID {
		return
	}
	l.favorite.State = "failed"
	l.favorite.Error = message
	_ = l.saveFavoriteLocked()
}

func (s *Server) runLibraryFavorite(ctx context.Context, requestID string) {
	if ctx == nil {
		ctx = context.Background()
	}
	l := s.agentLibrary
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		l.mu.Lock()
		if l.favorite == nil || l.favorite.ID != requestID || l.favorite.State != "running" {
			l.mu.Unlock()
			return
		}
		f := *l.favorite
		a := *l.records[f.Harness]
		if a.Operation != nil {
			op := *a.Operation
			a.Operation = &op
		}
		l.mu.Unlock()
		if a.Uncertainty != "" {
			s.failLibraryFavorite(requestID, a.Uncertainty)
			return
		}
		// An operation receipt can survive a lost write of its link into the
		// favorite request. Adopt that newer handle before deciding to launch;
		// even a completed failure must not cause an automatic reinstall.
		if f.Stage == "install" && f.Operation == "" && a.Operation != nil && a.Operation.StartedAt.After(f.StartedAt) {
			f.Operation = a.Operation.ID
			l.mu.Lock()
			if l.favorite.ID == requestID {
				l.favorite.Operation = f.Operation
				_ = l.saveFavoriteLocked()
			}
			l.mu.Unlock()
		}
		if f.Operation != "" {
			if a.Operation == nil || a.Operation.ID != f.Operation {
				s.failLibraryFavorite(requestID, "Setup operation changed; choose the default again after it finishes")
				return
			}
			if a.Operation.State == "failed" {
				message := a.Operation.Error
				if message == "" {
					message = "Agent setup failed"
				}
				s.failLibraryFavorite(requestID, message)
				return
			}
		}
		pending := libraryOperationPending(a.Operation) && !a.Operation.AuthConfirmed
		switch f.Stage {
		case "install":
			if a.Installation == "absent" {
				if f.Operation != "" && !pending {
					s.failLibraryFavorite(requestID, "Installation did not confirm an executable")
					return
				}
				if !pending && f.Operation == "" {
					s.startLibraryOperation(ctx, f.Harness, "install")
				}
				l.mu.Lock()
				if l.favorite.ID == requestID {
					if op := l.records[f.Harness].Operation; op != nil {
						l.favorite.Operation = op.ID
						_ = l.saveFavoriteLocked()
					}
				}
				l.mu.Unlock()
			} else if a.Installation == "present" && !pending {
				l.mu.Lock()
				if l.favorite.ID == requestID {
					l.favorite.Stage = "enable"
					l.favorite.Operation = ""
					_ = l.saveFavoriteLocked()
				}
				l.mu.Unlock()
			}
		case "enable":
			if !pending {
				l.mu.Lock()
				if l.favorite.ID != requestID {
					l.mu.Unlock()
					return
				}
				a := l.records[f.Harness]
				if libraryOperationPending(a.Operation) && !a.Operation.AuthConfirmed {
					l.mu.Unlock()
					break
				}
				if a.Installation != "present" {
					l.mu.Unlock()
					s.failLibraryFavorite(requestID, "Installation is no longer confirmed")
					return
				}
				changed := !a.Enabled
				if changed {
					prior, known := l.intents[f.Harness]
					l.intents[f.Harness] = true
					if err := l.saveIntentsLocked(); err != nil {
						if known {
							l.intents[f.Harness] = prior
						} else {
							delete(l.intents, f.Harness)
						}
						l.mu.Unlock()
						s.failLibraryFavorite(requestID, "Could not enable the selected agent")
						return
					}
					a.Enabled = true
					a.Revision++
				}
				l.favorite.Stage = "prepare"
				l.favorite.Operation = ""
				err := l.saveFavoriteLocked()
				l.mu.Unlock()
				if err != nil {
					s.failLibraryFavorite(requestID, "Could not retain default-agent setup")
					return
				}
			}
		case "prepare":
			if a.Installation != "present" || !a.Enabled {
				s.failLibraryFavorite(requestID, "The agent must remain installed and enabled to finish setup")
				return
			}
			if !pending {
				s.sdkChats.setRuntimeStopped(false, false)
				s.prepareLibraryAgent(ctx, f.Harness)
			}
			l.mu.Lock()
			if l.favorite.ID == requestID {
				l.favorite.Stage = "save"
				if op := l.records[f.Harness].Operation; libraryOperationPending(op) || op != nil && op.StartedAt.After(f.StartedAt) && op.State == "failed" {
					l.favorite.Operation = op.ID
				}
				_ = l.saveFavoriteLocked()
			}
			l.mu.Unlock()
		case "save":
			if a.Installation != "present" || !a.Enabled {
				s.failLibraryFavorite(requestID, "The agent must remain installed and enabled to become the default")
				return
			}
			if !pending {
				if !a.Ready {
					if !s.checkLibraryAgent(ctx, f.Harness, true) {
						s.failLibraryFavorite(requestID, "Finish the agent setup before making it the default")
						return
					}
					continue
				}
				l.favoriteMu.Lock()
				l.mu.Lock()
				current := l.favorite.ID == requestID && l.favorite.State == "running"
				agent := l.records[f.Harness]
				if !current {
					l.mu.Unlock()
					l.favoriteMu.Unlock()
					return
				}
				if agent.Installation != "present" || !agent.Enabled || !agent.Ready || agent.Uncertainty != "" {
					l.mu.Unlock()
					l.favoriteMu.Unlock()
					s.failLibraryFavorite(requestID, "The agent must remain installed and enabled to become the default")
					return
				}
				data, _ := json.Marshal(map[string]any{"ai": map[string]string{"default_harness": f.Harness}})
				patch, _ := chisocfg.ParsePatch(data)
				s.cfgMu.Lock()
				previous := f.PreviousDefault
				if s.cfg.AI.DefaultHarness == f.Harness {
					previous = f.Harness
				}
				_, err := s.persistConfigPatchLocked(patch, &previous)
				s.cfgMu.Unlock()
				if err == nil {
					l.favorite.State = "complete"
					l.favorite.Stage = "complete"
					_ = l.saveFavoriteLocked()
				}
				l.mu.Unlock()
				l.favoriteMu.Unlock()
				if err != nil {
					s.failLibraryFavorite(requestID, err.Error())
				}
				return
			}
		default:
			s.failLibraryFavorite(requestID, "Unknown default-agent setup stage")
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
