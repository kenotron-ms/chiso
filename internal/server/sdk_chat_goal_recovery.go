package server

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type nativeGoalRecoveryContextKey struct{}

var errNativeGoalRecoveryHeld = errors.New("native goal recovery is held by the current goal decision")

func goalRecoveryHeld(goal goalDocument) bool {
	return goal.HumanPaused || goal.State == "paused" && goal.AgentPauseRevision == 0
}

// Authority to attach an existing native goal is not authority to set a new
// objective, release a human hold, or repeat its original input.
func (h *sdkChatHost) nativeGoalRecoveryAllowedLocked(chat *sdkChat) bool {
	if chat == nil || chat.Archived || chat.NativeID == "" || (chat.Harness != "codex" && chat.Harness != "copilot" && chat.Harness != "amplifier-unified") {
		return false
	}
	goal, err := h.goals.currentState(*chat)
	if err != nil || goal.Mode == "muxterm-work" || goal.HumanPaused || goal.AgentPauseRevision != 0 || goal.RequestedRevision == 0 || goal.AppliedRevision != goal.RequestedRevision || goal.ExecutionAuthorizedRevision != goal.RequestedRevision {
		return false
	}
	if goal.State != "active" && goal.State != "continuing" && goal.State != "uncertain" && goal.State != "awaiting-native-observation" {
		return false
	}
	for _, item := range h.workItems {
		if workGoalMatches(item, chat.ID, goal) {
			return item.Status == "active" && !item.HeldByHuman && item.Readiness == "ready" && !(item.Recovery != nil && item.Recovery.State == "exhausted")
		}
	}
	for _, revision := range goal.Revisions {
		if revision.Revision == goal.RequestedRevision {
			return !strings.HasPrefix(revision.Provenance, "filed-work:") && !strings.HasPrefix(revision.Provenance, "human-work-")
		}
	}
	return false
}

// Poll actual adapter residency. A completed turn can leave an unfinished
// authorized goal idle after its process is lost; Ready alone is not a handle.
func (s *Server) reconcileNativeGoalResidency(ctx context.Context) {
	h := s.sdkChats
	h.mu.Lock()
	if h.manualStopped || h.recoveryClosing {
		h.mu.Unlock()
		return
	}
	var candidates []sdkChat
	for _, chat := range h.chats {
		if chat.State == "ready" && h.nativeGoalRecoveryAllowedLocked(chat) {
			candidates = append(candidates, *chat)
		}
	}
	for _, incident := range h.recoveryIncidents {
		for id, target := range incident.Chats {
			if target.State == "retry-check" && !time.Now().Before(target.NextCheckAt) {
				target.State = "checking"
				go h.reconcileInterruptedTurn(incident.ID, id, target.EventID)
			}
			if target.State == "goal-recovery" && !target.running && !time.Now().Before(target.NextCheckAt) {
				target.running = true
				go h.reattachNativeGoal(incident.ID, id, target.EventID)
			}
		}
	}
	running := h.running
	h.mu.Unlock()
	if len(candidates) == 0 {
		return
	}
	if !running {
		for _, chat := range candidates {
			if h.ensure(chat.Harness) == nil {
				running = true
				break
			}
		}
	}
	if !running {
		return
	}
	resident := map[string]bool{}
	probe, cancel := context.WithTimeout(ctx, 3*time.Second)
	raw, err := h.callNode(probe, "runtime-busy", map[string]any{})
	cancel()
	if err != nil {
		return
	}
	var state struct {
		ResidentIDs []string `json:"residentIds"`
	}
	if json.Unmarshal(raw, &state) != nil || state.ResidentIDs == nil {
		return
	}
	for _, id := range state.ResidentIDs {
		resident[id] = true
	}
	occurrence := "attachment:" + sdkID()
	for _, snapshot := range candidates {
		h.mu.Lock()
		chat := h.chats[snapshot.ID]
		eligible := !h.manualStopped && chat != nil && chat.State == "ready" && !resident[chat.ID] && h.nativeGoalRecoveryAllowedLocked(chat)
		h.mu.Unlock()
		if eligible {
			h.appendEvent(sdkEvent{SessionID: snapshot.ID, Type: "session.uncertain", Kind: "goal-attachment", IncidentKey: "runtime:node", IncidentOccurrence: occurrence, Message: "The approved native goal has no attached runtime. Reattaching without replaying its input."})
		}
	}
}

func (h *sdkChatHost) reattachNativeGoal(incidentID, id, eventID string) {
	lock := h.adapterLock(id)
	lock.Lock()
	defer lock.Unlock()
	defer func() {
		h.mu.Lock()
		if inc := h.recoveryIncidents[incidentID]; inc != nil {
			if t := inc.Chats[id]; t != nil && t.EventID == eventID {
				t.running = false
			}
		}
		h.mu.Unlock()
	}()
	for attempt := 0; attempt < 3; attempt++ {
		h.mu.Lock()
		incident := h.recoveryIncidents[incidentID]
		if incident == nil {
			h.mu.Unlock()
			return
		}
		target := incident.Chats[id]
		chat := h.chats[id]
		if target == nil || target.EventID != eventID || target.State != "goal-recovery" || chat == nil || h.recoveryClosing || h.manualStopped {
			h.mu.Unlock()
			return
		}
		if !h.nativeGoalRecoveryAllowedLocked(chat) {
			h.mu.Unlock()
			h.requireInterruptedTurn(incidentID, id, eventID, "The existing goal no longer authorizes automatic attachment.")
			return
		}
		snapshot := *chat
		target.Attempts++
		h.saveRecoveryIncidentsLocked()
		h.mu.Unlock()
		base := context.WithValue(h.goalDispatch.ctx, nativeGoalRecoveryContextKey{}, true)
		probe, cancel := context.WithTimeout(base, 10*time.Second)
		observedAfter := time.Now().UTC()
		err := h.resume(probe, &snapshot)
		if err == nil {
			err = h.refreshNativeGoal(probe, snapshot)
		}
		cancel()
		h.mu.Lock()
		target = incident.Chats[id]
		chat = h.chats[id]
		if target.EventID != eventID || target.State != "goal-recovery" {
			h.mu.Unlock()
			return
		}
		observed := false
		if chat != nil {
			goal, readErr := h.goals.currentState(*chat)
			observed = readErr == nil && goal.NativeGoal != nil && !goal.NativeGoal.At.Before(observedAfter) &&
				(goal.NativeGoal.State == "active" || goal.NativeGoal.State == "continuing")
		}
		if err == nil && observed && h.nativeGoalRecoveryAllowedLocked(chat) {
			target.State = "recovered"
			target.Evidence = "Reattached the same authorized native goal; no input or goal activation was replayed."
			chat.RecoveryChecking = false
			if chat.State == "uncertain" {
				chat.State = "ready"
			}
			_ = h.saveLocked(chat)
			h.notifyChatSnapshotLocked(chat)
			h.publishRecoveryIncidentLocked(incident)
			h.mu.Unlock()
			return
		}
		evidence := "Native goal attachment did not establish an active authorized goal."
		if err != nil {
			evidence = err.Error()
		}
		target.Evidence = evidence
		h.saveRecoveryIncidentsLocked()
		h.mu.Unlock()
		if attempt < 2 {
			select {
			case <-h.goalDispatch.ctx.Done():
				return
			case <-time.After(time.Duration(attempt+1) * time.Second):
			}
			continue
		}
		if err != nil && automaticRecoveryFailure(evidence) {
			h.mu.Lock()
			if target.EventID == eventID && target.State == "goal-recovery" {
				target.NextCheckAt = time.Now().Add(time.Minute)
				h.saveRecoveryIncidentsLocked()
			}
			h.mu.Unlock()
			return
		}
		h.requireInterruptedTurn(incidentID, id, eventID, evidence)
		return
	}
}
