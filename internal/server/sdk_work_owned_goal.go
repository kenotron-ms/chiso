package server

import (
	"log"
	"slices"
	"time"
)

// A reused chat can retain historical Work links. Only the selected owner's
// current filed condition can participate in the lifecycle.
func workGoalMatches(item *sdkWorkItem, chatID string, document goalDocument) bool {
	if item == nil || document.Mode == "muxterm-work" || item.Dispatch != nil && item.Dispatch.GoalMode != "native" || item.OwnerSessionID != chatID || item.GoalRevision < 1 || (item.GoalFiledRevision != item.GoalRevision && item.GoalApproved != item.GoalRevision) {
		return false
	}
	for _, revision := range document.Revisions {
		if revision.Revision != document.RequestedRevision || revision.Condition != item.GoalCondition {
			continue
		}
		if item.NativeGoal != nil {
			return item.NativeGoal.ChatID == chatID && item.NativeGoal.Mode == document.Mode && (document.NativeGoal != nil && item.NativeGoal.NativeID == document.NativeGoal.NativeID) && item.NativeGoal.ChatRevision == revision.Revision && item.NativeGoal.ConditionHash == workGoalHash(item.GoalCondition) && (item.Dispatch == nil || item.Dispatch.SessionID == chatID)
		}
		if item.Dispatch == nil {
			return true
		}
		return item.Dispatch.SessionID == chatID &&
			(revision.Provenance == "filed-work:"+item.ID ||
				revision.Provenance == "human-work-approval:"+item.ID ||
				revision.Provenance == "human-work-replacement:"+item.ID)
	}
	return false
}

// Retained application goals remain inspectable from their exact Work link.
// This read projection never grants execution or goal-control authority.
func (h *sdkChatHost) workGoalReadMatchesLocked(workID, chatID string, document goalDocument) bool {
	if h.workGoalControlMatchesLocked(workID, chatID, document) {
		return true
	}
	item := h.workItems[workID]
	return item != nil && item.Dispatch != nil && (document.Mode == "muxterm-work" || item.Dispatch.GoalMode != "native") &&
		item.Dispatch.SessionID == chatID && (item.OwnerSessionID == "" || item.OwnerSessionID == chatID) &&
		currentGoalCondition(document) == item.GoalCondition
}

func (h *sdkChatHost) workGoalControlMatchesLocked(workID, chatID string, document goalDocument) bool {
	item := h.workItems[workID]
	chat := h.chats[chatID]
	return item != nil && chat != nil && !chat.Archived &&
		(item.Status == "active" || item.Status == "blocked") &&
		workGoalMatches(item, chatID, document)
}

// Caller holds h.mu. Observation metadata never advances Work status or its
// evidence gates. The exact native objective and current ledger must agree.
func (h *sdkChatHost) projectWorkGoalObservationLocked(chat *sdkChat, event sdkEvent) {
	if (event.Type != "goal.progress" && event.Type != "goal.snapshot") || event.Goal == nil || event.GoalState == "" {
		return
	}
	document, err := h.goals.update(*chat, nil)
	if err != nil || document.RequestedRevision == 0 ||
		(event.GoalControlVersion != nil && *event.GoalControlVersion != document.ControlVersion && document.NativeGoal == nil) {
		return
	}
	// A confirmed clear has an empty native objective. Its versioned receipt
	// identifies the approved goal whose observation should become cleared.
	confirmedClear := false
	if event.GoalState == "cleared" && *event.Goal == "" && document.NativeGoal != nil {
		confirmedClear = true
	}
	if event.GoalState == "cleared" && *event.Goal == "" && event.GoalControlVersion != nil {
		for i := len(document.Receipts) - 1; i >= 0; i-- {
			receipt := document.Receipts[i]
			if receipt.ControlVersion == *event.GoalControlVersion && receipt.Action == "clear" && receipt.Status == "acknowledged" {
				confirmedClear = true
				break
			}
		}
	}
	if document.AppliedRevision != document.RequestedRevision && !confirmedClear {
		return
	}
	for _, item := range h.workItems {
		if (!confirmedClear && item.GoalCondition != *event.Goal) || !workGoalMatches(item, chat.ID, document) ||
			(item.Status != "active" && item.Status != "blocked" && item.Status != "review") {
			continue
		}
		if item.GoalObservation != nil && (item.GoalObservation.EventID == event.ID || event.At.Before(item.GoalObservation.At)) {
			continue
		}
		copy := *item
		copy.GoalObservation = &sdkWorkGoalObservation{EventID: event.ID, State: event.GoalState, Summary: event.GoalSummary, At: event.At}
		if err := h.saveWorkLocked(&copy); err != nil {
			log.Printf("record Work goal observation %s: %v", item.ID, err)
		}
	}
}

// Retained application-owned assignments are historical records, never native
// authority. Hold further dispatch without changing their condition, owner,
// transcript, goal revisions or human pause. An in-flight turn is not interrupted.
func (s *Server) reconcileRetiredWorkGoals() {
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, item := range h.workItems {
		if item.Dispatch == nil || item.Dispatch.GoalMode == "native" ||
			item.Dispatch.GoalMode != "muxterm-work" && item.Dispatch.SessionID == "" ||
			item.Status == "done" || item.Status == "cancelled" || item.Status == "blocked" {
			continue
		}
		copy := *item
		copy.Status = "blocked"
		copy.BlockedReason = "This retained Work used a retired Chiso-owned goal. No continuation or native activation was sent."
		if item.Dispatch.GoalMode != "muxterm-work" {
			copy.BlockedReason = "This retained Work has no qualified native goal assignment. Application kickoff and continuation are retired; no input or native activation was sent."
		}
		copy.NextAction = "Inspect the existing worker and receipts. Explicitly choose and authorize a native goal assignment; the filed condition and history are preserved."
		copy.NeedsHuman = true
		copy.Revision++
		copy.UpdatedAt = time.Now().UTC()
		copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{
			ID: sdkID(), ClientRef: "retired-app-goal:" + item.ID, At: copy.UpdatedAt,
			Actor: sdkWorkActor{Kind: "external-tool"}, Summary: "Retained application goal requires native assignment",
			Text: copy.BlockedReason, Status: "blocked"})
		if err := h.saveWorkLocked(&copy); err != nil {
			log.Printf("hold retired Work goal %s: %v", item.ID, err)
		}
	}
}

// Old continuation receipts remain readable but cannot admit another input.
func (h *sdkChatHost) workContinuationEligibleLocked(workID, chatID, eventID string) bool {
	return false
}
