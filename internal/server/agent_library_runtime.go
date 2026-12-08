package server

import (
	"context"
	"encoding/json"
	"fmt"
	"time"
)

type libraryRuntimeObservation struct {
	state, key string
	at         time.Time
}

// One observer reads the already-running shared host's in-memory process facts.
// It never calls ensure(), a harness, a provider, or a registry. Catalog growth
// does not multiply IPC or startup work. Loss of observation is neutral.
func (s *Server) observeLibraryRuntimes(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		h := s.sdkChats
		h.mu.Lock()
		running := h.running
		hostKey := fmt.Sprintf("%p:%t", h.process, running)
		h.mu.Unlock()
		states := map[string]libraryRuntimeObservation{}
		for _, d := range libraryAgents {
			states[d.ID] = libraryRuntimeObservation{state: "stopped", key: hostKey, at: time.Now()}
		}
		if running {
			for id := range states {
				states[id] = libraryRuntimeObservation{state: "unknown", key: hostKey + ":unobserved", at: time.Now()}
			}
			checkCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
			data, err := h.callNode(checkCtx, "runtime-observe", map[string]any{})
			cancel()
			var observation struct {
				Harnesses []struct{ Harness, State, Generation string }
			}
			if err != nil || json.Unmarshal(data, &observation) != nil {
				for id := range states {
					states[id] = libraryRuntimeObservation{state: "unknown", key: hostKey + ":unknown", at: time.Now()}
				}
			} else {
				for _, row := range observation.Harnesses {
					if _, ok := states[row.Harness]; ok {
						states[row.Harness] = libraryRuntimeObservation{state: row.State, key: hostKey + ":" + row.Generation + ":" + row.State, at: time.Now()}
					}
				}
			}
		}
		// Reject observations from a host generation replaced while IPC was in flight.
		h.mu.Lock()
		same := hostKey == fmt.Sprintf("%p:%t", h.process, h.running)
		h.mu.Unlock()
		if same {
			l := s.agentLibrary
			l.mu.Lock()
			for id, observation := range states {
				if l.runtime == nil {
					l.runtime = map[string]libraryRuntimeObservation{}
				}
				a := l.records[id]
				if op := a.Operation; op != nil && op.Kind == "auth" && op.AuthConfirmed && libraryOperationPending(op) {
					if op.PTYKnown && op.PTYAlive {
						observation.state = "running"
						observation.key += ":pty:" + op.ID
					} else if !op.PTYKnown && observation.state != "running" {
						observation.state = "unknown"
						observation.key += ":pty-unknown:" + op.ID
					}
				}
				previous := l.runtime[id]
				l.runtime[id] = observation
				if previous.key != observation.key {
					a.RuntimeRevision++
					a.CheckedAt = time.Time{}
				}
				a.Runtime = observation.state
			}
			l.mu.Unlock()
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
