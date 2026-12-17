package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"time"
)

const maxWorkerRecoveryAttempts = 3

// Recovery is an internal operation receipt, not a change of Work authority.
// A stable clientRef is reserved before sending. Existing input receipts are
// reconciled, never resent, even when the acknowledgement was lost.
type sdkWorkRecovery struct {
	EventID   string    `json:"eventId"`
	ClientRef string    `json:"clientRef"`
	State     string    `json:"state"`
	Automatic bool      `json:"automatic,omitempty"`
	Attempts  int       `json:"attempts"`
	NextAt    time.Time `json:"nextAt"`
	Detail    string    `json:"detail,omitempty"`
}

func workRecoveryChat(item *sdkWorkItem) string {
	if trackingWork(item) {
		return ""
	}
	if item.OwnerSessionID != "" {
		return item.OwnerSessionID
	}
	if item.Dispatch != nil && item.Dispatch.State == "sent" {
		return item.Dispatch.SessionID
	}
	return ""
}

// Terminal Antigravity recovery decisions need the persisted native observations.
// Other harnesses retain the lightweight authorization-only ledger read.
func (h *sdkChatHost) workRecoveryGoalLocked(chat sdkChat) (goalDocument, error) {
	if chat.Harness == "antigravity" {
		return h.goals.update(chat, nil)
	}
	return h.goals.currentState(chat)
}

// Caller holds h.mu. Legacy kickoff reservations have not claimed yet; validate
// their selected chat against the same filed goal without assigning ownership.
func (h *sdkChatHost) workerRecoveryAuthorityLocked(item *sdkWorkItem, chat *sdkChat) (bool, string) {
	if item == nil || chat == nil || chat.Archived || item.HeldByHuman || item.Readiness != "ready" ||
		(item.Status != "active" && !(item.Status == "open" && item.OwnerSessionID == "")) || workRecoveryChat(item) != chat.ID || !workGoalDispatchAuthorized(item) || len(h.workWaitingOnLocked(item)) != 0 {
		return false, "Work is no longer authorized for recovery."
	}
	goal, err := h.workRecoveryGoalLocked(*chat)
	if err != nil {
		return false, "The goal ledger could not be read: " + err.Error()
	}
	if goal.HumanPaused || goal.AgentPauseRevision != 0 || goal.State == "paused" || goal.State == "cleared" || goal.State == "blocked" {
		return false, "The human goal pause or clear remains in effect."
	}
	candidate := *item
	candidate.OwnerSessionID = chat.ID
	if !workGoalMatches(&candidate, chat.ID, goal) || goal.RequestedRevision == 0 || goal.ExecutionAuthorizedRevision != goal.RequestedRevision {
		return false, "The current goal receipt does not authorize the exact filed Work condition."
	}
	if antigravityWorkTerminalReceipt(item, chat, goal) != nil {
		return false, "The native goal already reported completion; reconcile its terminal receipt instead of sending recovery input."
	}
	return true, ""
}

func (h *sdkChatHost) workRecoveryTargetLocked(chatID string) (*chatRecoveryIncident, *chatRecoveryTarget) {
	for _, incident := range h.recoveryIncidents {
		if target := incident.Chats[chatID]; target != nil && !incident.Resolved && target.State != "recovered" {
			return incident, target
		}
	}
	return nil, nil
}

func (h *sdkChatHost) automaticWorkRecoveryLocked(chatID string) bool {
	chat := h.chats[chatID]
	for _, item := range h.workItems {
		if item.Recovery != nil && item.Recovery.State == "exhausted" {
			continue
		}
		if ok, _ := h.workerRecoveryAuthorityLocked(item, chat); ok {
			return true
		}
	}
	return false
}

func (h *sdkChatHost) workRecoveryAdmissionLocked(workID, chatID, eventID string) bool {
	item := h.workItems[workID]
	chat := h.chats[chatID]
	if item == nil || chat == nil || item.Recovery == nil || item.Recovery.EventID != eventID || item.Recovery.State != "preparing" ||
		(chat.State != "uncertain" && chat.State != "failed" && chat.State != "ready") {
		return false
	}
	ok, _ := h.workerRecoveryAuthorityLocked(item, chat)
	return ok
}

func (h *sdkChatHost) saveWorkerRecoveryLocked(item *sdkWorkItem, recovery sdkWorkRecovery, summary string) error {
	copy := *item
	copy.Recovery = &recovery
	copy.UpdatedAt = time.Now().UTC()
	copy.Revision++
	copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: fmt.Sprintf("worker-recovery:%s:%d:%s", recovery.EventID, recovery.Attempts, recovery.State), At: copy.UpdatedAt, Actor: sdkWorkActor{Kind: "external-tool"}, Summary: summary, Text: recovery.Detail, LinkedSessionID: workRecoveryChat(item)})
	return h.saveWorkLocked(&copy)
}

// One bounded operation per scheduler pass; other Work keeps progressing while
// this operation backs off. Holds and external decisions are never released.
func (s *Server) reconcileWorkRecoveries(ctx context.Context) {
	h := s.sdkChats
	h.mu.Lock()
	var selected sdkWorkItem
	var chatID string
	var recovery sdkWorkRecovery
	for _, item := range h.workItems {
		id := workRecoveryChat(item)
		chat := h.chats[id]
		if id == "" || chat == nil || item.HeldByHuman || item.Status == "blocked" || item.Status == "done" || item.Status == "cancelled" || item.Status == "review" || workStarting(item) {
			continue
		}
		if item.Recovery != nil && item.Recovery.State == "accepted" && chat.State == "ready" && chat.LastTurnOutcome == "completed" {
			next := *item.Recovery
			next.State = "recovered"
			next.Attempts = 0
			next.Detail = "The recovery input completed in the original chat."
			_ = h.saveWorkerRecoveryLocked(item, next, "Worker recovered without human intervention")
			continue
		}
		needsRecovery := chat.State == "uncertain" || chat.State == "failed" || item.OwnerSessionID == "" && chat.State == "ready" && item.Dispatch != nil && time.Since(item.Dispatch.UpdatedAt) > 30*time.Second
		if !needsRecovery {
			continue
		}
		incident, target := h.workRecoveryTargetLocked(id)
		if chat.RecoveryChecking && (target == nil || target.State == "checking") {
			continue
		}
		if item.Recovery != nil && (item.Recovery.State == "exhausted" || time.Now().Before(item.Recovery.NextAt)) {
			continue
		}
		allowed, reason := h.workerRecoveryAuthorityLocked(item, chat)
		if !allowed {
			// Explicit human holds are preserved without a new failure notification.
			goal, err := h.workRecoveryGoalLocked(*chat)
			if err == nil && (goal.HumanPaused || goal.RequestedRevision > 0 && (goal.State == "paused" || goal.State == "cleared") || antigravityWorkTerminalReceipt(item, chat, goal) != nil) {
				continue
			}
			next := sdkWorkRecovery{EventID: "recovery:" + id + ":" + chat.TurnStartedAt.Format(time.RFC3339Nano), State: "exhausted", Detail: reason}
			_ = h.saveWorkerRecoveryLocked(item, next, "Worker recovery requires an authority decision")
			if incident != nil && target != nil {
				h.markRecoveryRequiredLocked(incident, target)
				target.Evidence = reason
				chat.RecoveryChecking = false
				_ = h.saveLocked(chat)
				h.notifyChatSnapshotLocked(chat)
				h.publishRecoveryIncidentLocked(incident)
			}
			continue
		}
		token := "recovery:" + id + ":" + chat.TurnStartedAt.Format(time.RFC3339Nano)
		if target != nil {
			token = "recovery:" + target.EventID
		}
		recovery = sdkWorkRecovery{EventID: token, ClientRef: "work-recover:" + item.ID + ":" + token, State: "waiting"}
		if item.Recovery != nil {
			recovery.Attempts = item.Recovery.Attempts
			if item.Recovery.EventID == token {
				recovery = *item.Recovery
			}
		}
		if recovery.Attempts >= maxWorkerRecoveryAttempts && !recovery.Automatic {
			recovery.State = "exhausted"
			recovery.Detail = fmt.Sprintf("Worker recovery exhausted %d receipt-aware attempts. Last observation: %s", recovery.Attempts, recovery.Detail)
			_ = h.saveWorkerRecoveryLocked(item, recovery, "Worker recovery exhausted supported attempts")
			if target != nil {
				h.markRecoveryRequiredLocked(incident, target)
				target.Evidence = recovery.Detail
				chat.RecoveryChecking = false
				_ = h.saveLocked(chat)
				h.notifyChatSnapshotLocked(chat)
				h.publishRecoveryIncidentLocked(incident)
			}
			continue
		}
		recovery.State = "preparing"
		recovery.Attempts++
		recovery.NextAt = time.Now().Add(time.Duration(min(recovery.Attempts, 4)) * 15 * time.Second)
		recovery.Detail = fmt.Sprintf("Checking prior receipts and recovering the same worker, attempt %d; transport failures back off after %d fast attempts. Accepted actions will not be replayed.", recovery.Attempts, maxWorkerRecoveryAttempts)
		if err := h.saveWorkerRecoveryLocked(item, recovery, "Recovering interrupted worker"); err != nil {
			log.Printf("reserve Work recovery %s: %v", item.ID, err)
			continue
		}
		if target != nil {
			target.State = "work-recovery"
			h.saveRecoveryIncidentsLocked()
		}
		chat.RecoveryChecking = true
		_ = h.saveLocked(chat)
		h.notifyChatSnapshotLocked(chat)
		selected = *h.workItems[item.ID]
		chatID = id
		break
	}
	h.mu.Unlock()
	if chatID == "" {
		return
	}
	content := "Recover Work " + selected.Reference + " in this same chat after an interrupted runtime. Read its current record, comments, transcript and durable tool/session receipts before acting. Claim the existing reservation if it is still unclaimed. Verify which actions already ran, and continue only unfinished work. Never repeat an accepted irreversible action without establishing its outcome. Preserve every human pause, hold and external decision. Keep the exact filed condition unchanged:\n\n" + selected.GoalCondition + workExecutionGuidance
	// The same content and reference are stable across retries of this operation.
	payload, _ := json.Marshal(map[string]string{"clientRef": recovery.ClientRef, "content": content})
	sendCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	sendCtx = context.WithValue(sendCtx, nativeGoalRecoveryContextKey{}, true)
	sendCtx = context.WithValue(sendCtx, sdkWorkKickoffContextKey{}, selected.ID)
	sendCtx = context.WithValue(sendCtx, sdkWorkContinuationContextKey{}, recovery.EventID)
	request := httptest.NewRequestWithContext(sendCtx, http.MethodPost, "/api/sdk-chats/"+chatID+"/control-send", bytes.NewReader(payload))
	request.SetPathValue("id", chatID)
	response := httptest.NewRecorder()
	nativeAttached := false
	nativeTerminal := false
	nativeObservationUnconfirmed := false
	antigravityNative := false
	h.mu.Lock()
	chat := h.chats[chatID]
	nativeGoal := chat != nil && (chat.Harness == "codex" || chat.Harness == "copilot") && selected.Dispatch != nil && selected.Dispatch.GoalMode == "native"
	var snapshot sdkChat
	if chat != nil {
		snapshot = *chat
		antigravityNative = chat.Harness == "antigravity" && selected.Dispatch != nil && selected.Dispatch.GoalMode == "native"
	}
	recoveryTurnStartedAt := snapshot.TurnStartedAt
	h.mu.Unlock()
	if nativeGoal || antigravityNative {
		lock := h.adapterLock(chatID)
		lock.Lock()
		probeErr := h.resume(sendCtx, &snapshot)
		lock.Unlock()
		if probeErr != nil {
			http.Error(response, probeErr.Error(), 502)
		} else {
			h.mu.Lock()
			currentChat := h.chats[chatID]
			if currentChat != nil {
				goal, _ := h.workRecoveryGoalLocked(*currentChat)
				nativeAttached = h.nativeGoalRecoveryAllowedLocked(currentChat) && (goal.State == "active" || goal.State == "continuing")
			}
			h.mu.Unlock()
			if antigravityNative {
				h.mu.Lock()
				currentChat := h.chats[chatID]
				if currentChat != nil {
					goal, err := h.workRecoveryGoalLocked(*currentChat)
					nativeTerminal = err == nil && antigravityWorkTerminalReceipt(h.workItems[selected.ID], currentChat, goal) != nil
				}
				h.mu.Unlock()
				if !nativeTerminal {
					nativeObservationUnconfirmed = true
					http.Error(response, "Antigravity transport attached; native goal continuation remains unconfirmed. No recovery input or goal restart was sent. Inspect native progress before an explicit Resume.", http.StatusConflict)
				}
			} else if !nativeAttached {
				s.handleSDKControlSend(response, request)
			}
		}
	} else {
		s.handleSDKControlSend(response, request)
	}
	var ack sdkControlReceipt
	accepted := nativeAttached || nativeTerminal || (response.Code == 200 || response.Code == 202) && json.Unmarshal(response.Body.Bytes(), &ack) == nil && ack.Status == "accepted"
	h.mu.Lock()
	defer h.mu.Unlock()
	current := h.workItems[selected.ID]
	if current == nil || current.Recovery == nil || current.Recovery.EventID != recovery.EventID || current.Recovery.State != "preparing" ||
		current.GoalRevision != selected.GoalRevision || current.GoalCondition != selected.GoalCondition || workRecoveryChat(current) != chatID {
		return
	}
	recovery = *current.Recovery
	if nativeTerminal {
		currentChat := h.chats[chatID]
		if currentChat == nil {
			return
		}
		goal, err := h.workRecoveryGoalLocked(*currentChat)
		nativeTerminal = err == nil && antigravityWorkTerminalReceipt(current, currentChat, goal) != nil
		accepted = nativeTerminal
		if !nativeTerminal {
			http.Error(response, "Native goal scope changed before recovery reconciliation; no input was sent.", http.StatusConflict)
		}
	}
	if !accepted {
		if chat := h.chats[chatID]; chat != nil {
			goal, _ := h.workRecoveryGoalLocked(*chat)
			if goalRecoveryHeld(goal) || antigravityNative && goal.AgentPauseRevision != 0 {
				recovery.State = "held"
				recovery.Detail = "Recovery held by the existing native goal pause."
				if incident, target := h.workRecoveryTargetLocked(chatID); target != nil {
					target.State = "held"
					target.Evidence = recovery.Detail
					h.publishRecoveryIncidentLocked(incident)
				}
				chat.RecoveryChecking = false
				_ = h.saveLocked(chat)
				h.notifyChatSnapshotLocked(chat)
				_ = h.saveWorkerRecoveryLocked(current, recovery, "Worker recovery held by goal pause")
				return
			}
		}
	}
	if accepted {
		recovery.State = "accepted"
		recovery.Detail = "The recovery instruction was accepted in the existing worker; the original action was not replayed."
		if nativeTerminal {
			recovery.State = "recovered"
			recovery.Detail = "The native goal already reported completion. No recovery input or goal activation was sent."
		} else if nativeAttached {
			recovery.Detail = "Reattached the same approved native goal; no input or goal activation was replayed."
		}
	} else {
		recovery.State = "waiting"
		recovery.Detail = fmt.Sprintf("Recovery attempt %d returned HTTP %d: %s", recovery.Attempts, response.Code, sdkTail(response.Body.String(), 1200))
		recovery.Automatic = automaticRecoveryFailure(recovery.Detail)
		if nativeObservationUnconfirmed {
			recovery.Automatic = false
		}
		// Inspect whether native resume itself woke the approved goal. Do not send
		// again when a receipt or a new running generation establishes admission.
		if chat := h.chats[chatID]; !antigravityNative && chat != nil && chat.State == "working" {
			recovery.State = "accepted"
			recovery.Detail = "Observed the approved native worker resume while reconciling its receipt."
		}
		// An existing uncertain receipt is observed again next pass using this same
		// reference. The control endpoint never replays it.
		if data, err := os.ReadFile(h.controlPath(chatID, recovery.ClientRef)); !antigravityNative && err == nil {
			var receipt sdkControlReceipt
			if json.Unmarshal(data, &receipt) == nil && h.acceptedEventLocked(chatID, receipt.InputID) {
				recovery.State = "accepted"
				recovery.Detail = "The input acceptance journal reconciled the lost recovery acknowledgement."
			}
		}
	}
	if err := h.saveWorkerRecoveryLocked(current, recovery, "Worker recovery receipt observed"); err != nil {
		log.Printf("save Work recovery %s: %v", current.ID, err)
	}
	sameRecoveryTurn := true
	if antigravityNative {
		chat := h.chats[chatID]
		sameRecoveryTurn = chat != nil && chat.TurnStartedAt.Equal(recoveryTurnStartedAt)
		if sameRecoveryTurn {
			chat.RecoveryChecking = false
			_ = h.saveLocked(chat)
			h.notifyChatSnapshotLocked(chat)
		}
	}
	if (recovery.State == "accepted" || nativeTerminal) && sameRecoveryTurn {
		if incident, target := h.workRecoveryTargetLocked(chatID); target != nil {
			target.State = "recovered"
			target.Evidence = recovery.Detail
			h.publishRecoveryIncidentLocked(incident)
		}
		if chat := h.chats[chatID]; chat != nil {
			chat.RecoveryChecking = false
			_ = h.saveLocked(chat)
			h.notifyChatSnapshotLocked(chat)
		}
	}
}

func workerRecoveryPending(item *sdkWorkItem) bool {
	return item.Recovery != nil && item.Recovery.State != "exhausted" && item.Recovery.State != "recovered"
}

func workerRecoveryFailure(item *sdkWorkItem) string {
	if item.Recovery != nil && item.Recovery.State == "exhausted" {
		return item.Recovery.Detail
	}
	return "No supported recovery could establish authority for the existing worker. Inspect the Work goal and current chat receipts."
}

func workRecoveryEvent(eventID string) bool { return strings.HasPrefix(eventID, "recovery:") }
