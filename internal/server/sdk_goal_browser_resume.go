package server

import (
	"fmt"
	"strings"
)

// A browser click controls the goal, but does not resolve Work blockers. Reject
// before recording a successful control that Work reconciliation would undo.
// Caller holds workSendMu and h.mu, in that order.
func (h *sdkChatHost) checkBrowserWorkResumeLocked(chatID string, document goalDocument) error {
	workID := ""
	for _, revision := range document.Revisions {
		if revision.Revision != document.RequestedRevision {
			continue
		}
		for _, prefix := range []string{"filed-work:", "human-work-approval:", "human-work-replacement:"} {
			if strings.HasPrefix(revision.Provenance, prefix) {
				workID = strings.TrimPrefix(revision.Provenance, prefix)
			}
		}
	}
	if workID == "" && document.Mode != "muxterm-work" {
		return nil
	}
	item := h.workItems[workID]
	if item == nil {
		return fmt.Errorf("Cannot resume: this Work goal has no confirmed assignment. Open Work and confirm its current owner and filed condition.")
	}
	// A paused first turn may not have claimed its reserved Work yet.
	unclaimed := item.Status == "open" && item.OwnerSessionID == "" && item.Dispatch != nil && item.Dispatch.SessionID == chatID && item.Dispatch.State == "sent"
	if (!unclaimed && !workGoalMatches(item, chatID, document)) || item.GoalReplacement != nil {
		return fmt.Errorf("Cannot resume %s: the owner or filed condition changed. Open Work and reconcile its current assignment first.", item.Reference)
	}
	reason := ""
	switch {
	case item.HeldByHuman:
		reason = "a human hold is still set"
	case item.Status != "active" && !unclaimed:
		reason = "Work is " + item.Status
	case item.Readiness != "ready":
		reason = "Work is not ready"
	case item.NeedsHuman:
		reason = "a human decision is still required"
	case item.BlockedReason != "":
		reason = item.BlockedReason
	case len(h.workWaitingOnLocked(item)) != 0:
		reason = "Work has unresolved dependencies"
	}
	for _, step := range item.Plan {
		if reason == "" && step.Status == "blocked" {
			reason = "blocked step: " + step.Title
		}
	}
	for _, blocker := range document.Blockers {
		if reason == "" && blocker.WorkID == item.ID && blocker.Status == "blocked" {
			reason = blocker.Reason
		}
	}
	if reason == "" {
		if chat := h.chats[chatID]; chat != nil && chat.State == "uncertain" {
			reason = "the previous chat input has an uncertain outcome; inspect its input receipt and transcript before authorizing recovery"
		}
	}
	if reason == "" {
		return nil
	}
	if item.BlockedReason != "" && reason != item.BlockedReason {
		reason += ": " + item.BlockedReason
	}
	next := item.NextAction
	if next == "" {
		next = "Open Work and resolve the recorded gate before resuming."
	}
	return fmt.Errorf("Cannot resume %s: %s. %s After resolving the gate, tell the owning chat to resume %s.", item.Reference, reason, next, item.Reference)
}
