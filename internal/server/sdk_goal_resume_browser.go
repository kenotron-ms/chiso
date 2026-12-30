package server

import (
	"net/http"
	"slices"
	"strings"
	"time"
)

// Caller holds h.mu and the Work send fence. A goal control cannot reconcile
// an interrupted input, and must not acknowledge a resume while that gate holds.
func (h *sdkChatHost) checkGoalResumeInputLocked(chatID string) error {
	chat := h.chats[chatID]
	if chat == nil || chat.Archived {
		return &goalRequestError{http.StatusConflict, "Chat unavailable; refresh before resuming"}
	}
	if chat.RecoveryChecking || chat.UpdateRecoveryUnix != 0 {
		return &goalRequestError{http.StatusLocked, "Input recovery pending; wait for confirmation"}
	}
	_, target := h.workRecoveryTargetLocked(chatID)
	if chat.State == "uncertain" || chat.State == "failed" || target != nil {
		return &goalRequestError{http.StatusConflict, "Interrupted input unconfirmed; inspect the turn before continuing"}
	}
	return nil
}

// A browser click carries the same scoped human authority as a conversational
// resume. Snapshot its current Work assignment under the admission locks, then
// use the shared Work/goal transition and dispatch fences. Never just activate
// the goal: reconciliation would project the still-blocked Work back onto it.
func (h *sdkChatHost) browserWorkResumeIntentLocked(chat sdkChat, document goalDocument, workID, receiptID, actor string) (*goalResumeIntent, error) {
	var item *sdkWorkItem
	for _, candidate := range h.workItems {
		if !workGoalMatches(candidate, chat.ID, document) || !slices.Contains([]string{"active", "blocked"}, candidate.Status) {
			continue
		}
		if workID != "" && candidate.ID != workID {
			continue
		}
		if item != nil {
			return nil, &goalRequestError{http.StatusConflict, "Multiple Work assignments; resume from the Work item"}
		}
		item = candidate
	}
	if item == nil {
		// Preserve the separate resume path for an unclaimed first kickoff.
		for _, candidate := range h.workItems {
			if candidate.OwnerSessionID == "" && (workID == "" || candidate.ID == workID) &&
				h.workGoalControlMatchesLocked(candidate.ID, chat.ID, document) {
				return nil, nil
			}
		}
		for _, revision := range document.Revisions {
			if revision.Revision == document.RequestedRevision && (strings.HasPrefix(revision.Provenance, "filed-work:") || strings.HasPrefix(revision.Provenance, "human-work-")) {
				return nil, &goalRequestError{http.StatusConflict, "Work assignment changed; inspect its current owner and goal"}
			}
		}
		return nil, nil
	}
	if document.AppliedRevision != document.RequestedRevision || item.GoalReplacement != nil {
		return nil, &goalRequestError{http.StatusConflict, "Goal update unconfirmed; inspect the current goal"}
	}
	if len(h.workWaitingOnLocked(item)) > 0 {
		return nil, &goalRequestError{http.StatusConflict, "Work dependencies unresolved; finish them before resuming"}
	}
	if item.Readiness != "ready" && !item.HeldByHuman {
		return nil, &goalRequestError{http.StatusConflict, "Work is not ready; review it before resuming"}
	}
	if item.Dispatch != nil {
		if slices.Contains([]string{"preparing", "uncertain"}, item.Dispatch.ContinuationState) {
			return nil, &goalRequestError{http.StatusConflict, "Continuation input unconfirmed; inspect its receipt"}
		}
		if item.Dispatch.GoalMode == "muxterm-work" && item.Dispatch.ContinuationCount >= maxWorkOwnedContinuations {
			return nil, &goalRequestError{http.StatusConflict, "Continuation limit reached; review Work progress"}
		}
	}
	intent := &goalResumeIntent{Source: "browser", Actor: actor, SourceChatID: chat.ID, InputID: receiptID,
		At: time.Now().UTC(), ChatID: chat.ID, GoalRevision: document.RequestedRevision, ControlVersion: document.ControlVersion,
		Condition: currentGoalCondition(document), HumanPaused: document.HumanPaused,
		WorkID: item.ID, WorkRevision: item.Revision, WorkGoalRevision: item.GoalRevision,
		OwnerSessionID: item.OwnerSessionID, BlockedReason: item.BlockedReason, HeldByHuman: item.HeldByHuman}
	for _, step := range item.Plan {
		if step.Status == "blocked" {
			intent.BlockedSteps = append(intent.BlockedSteps, step.ID)
		}
	}
	if len(intent.BlockedSteps) > 1 {
		return nil, &goalRequestError{http.StatusConflict, "Multiple blockers; say which blocker is resolved in chat"}
	}
	for _, blocker := range document.Blockers {
		if blocker.WorkID == item.ID && blocker.Status == "blocked" && !slices.Contains(intent.BlockedSteps, blocker.StepID) {
			return nil, &goalRequestError{http.StatusConflict, "Work blocker unresolved: " + blocker.ID}
		}
	}
	return intent, nil
}
