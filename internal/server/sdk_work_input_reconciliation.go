package server

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"time"
)

// Caller holds h.mu, after the terminal event has been synced to the journal.
// Older servers confused an interrupted input with uncertain managed goal
// authority. A later accepted and completed input can repair that projection;
// it cannot prove what the interrupted input did, or authorize replaying it.
func (h *sdkChatHost) reconcileCompletedWorkInputLocked(chat *sdkChat, completed sdkEvent) {
	if completed.Type != "turn.completed" || completed.ID == "" || chat.State != "ready" || chat.Archived {
		return
	}
	goal, err := h.goals.currentState(*chat)
	if err != nil || goal.Mode != "muxterm-work" || goal.State != "uncertain" || goal.HumanPaused || goal.AgentPauseRevision != 0 ||
		goal.RequestedRevision == 0 || len(goal.Revisions) == 0 || goal.AppliedRevision != goal.RequestedRevision || goal.ExecutionAuthorizedRevision != goal.RequestedRevision {
		return
	}
	for _, receipt := range goal.Receipts {
		if receipt.Revision == goal.RequestedRevision && (receipt.Status == "dispatching" || receipt.Status == "uncertain") {
			return // Input completion cannot settle an unconfirmed goal control.
		}
	}
	authorized := false
	for _, item := range h.workItems {
		if workGoalMatches(item, chat.ID, goal) && item.Status == "active" && item.Readiness == "ready" && !item.HeldByHuman &&
			!item.NeedsHuman && item.BlockedReason == "" && item.GoalReplacement == nil && len(h.workWaitingOnLocked(item)) == 0 &&
			!slices.ContainsFunc(item.Plan, func(step sdkWorkStep) bool { return step.Status == "blocked" }) &&
			!slices.ContainsFunc(goal.Blockers, func(blocker operationalBlocker) bool { return blocker.WorkID == item.ID && blocker.Status == "blocked" }) {
			authorized = true
			break
		}
	}
	if !authorized {
		return
	}
	f, err := os.Open(filepath.Join(h.dir, chat.ID+".ndjson"))
	if err != nil {
		return
	}
	defer f.Close()
	accepted := map[string]string{}
	interrupted, confirmed := false, false
	var completion sdkEvent
	scan := bufio.NewScanner(f)
	scan.Buffer(make([]byte, 64*1024), 8*1024*1024)
	for scan.Scan() {
		var event sdkEvent
		if json.Unmarshal(scan.Bytes(), &event) != nil {
			return // Do not infer recovery through an unreadable history gap.
		}
		switch event.Type {
		case "session.uncertain":
			interrupted, confirmed = true, false
			clear(accepted)
		case "error", "turn.cancelled":
			clear(accepted)
		case "input.accepted":
			if interrupted && event.InputID != "" && !event.At.Before(goal.Revisions[len(goal.Revisions)-1].At) {
				accepted[event.InputID] = event.GenerationID
			}
		case "turn.completed":
			if event.ID == completed.ID {
				completion = event
				for id, generation := range accepted {
					if slices.Contains(event.InputIDs, id) || event.GenerationID != "" && event.GenerationID == generation {
						confirmed = true
					}
				}
			}
			clear(accepted)
		}
	}
	if scan.Err() != nil || !confirmed {
		return
	}
	reason := "Later accepted input completed; managed Work authority remains applied. Interrupted input was not replayed."
	_, err = h.goals.update(*chat, func(document *goalDocument) error {
		if document.Version != goal.Version {
			return errGoalConflict
		}
		document.State = "active"
		document.Observations = append(document.Observations, goalObservation{At: time.Now().UTC(), NativeID: chat.NativeID,
			Event: sdkEvent{ID: "input-reconciled:" + completed.ID, SessionID: chat.ID, Type: "goal.input-reconciled", InputIDs: completion.InputIDs, GenerationID: completion.GenerationID, Message: reason}})
		return nil
	})
	if err == nil {
		chat.GoalState, chat.GoalReason = "active", reason
		if h.saveLocked(chat) == nil {
			h.notifyChatSnapshotLocked(chat)
		}
	}
}
