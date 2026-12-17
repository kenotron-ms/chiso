package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"
)

// Generic result updates cannot turn an unapplied human revision into runner
// acknowledgement. Explicit human Mark complete keeps its separate authority.
// Caller holds h.mu and the Work update admission fence.
func (h *sdkChatHost) workGoalAmendmentCompletionBlockedLocked(item *sdkWorkItem) bool {
	if item.GoalReplacement != nil {
		return true
	}
	amended := slices.ContainsFunc(item.Updates, func(update sdkWorkUpdate) bool {
		return update.Actor.Kind == "human" && update.GoalRevision == item.GoalRevision &&
			strings.HasPrefix(update.ClientRef, "work-replace:"+item.ID+":")
	})
	if !amended {
		return false
	}
	chat := h.chats[item.OwnerSessionID]
	if chat == nil || chat.Archived {
		return true
	}
	goal, err := h.goals.currentState(*chat)
	if err != nil || goal.HumanPaused || goal.AgentPauseRevision != 0 || goal.RequestedRevision == 0 ||
		goal.AppliedRevision != goal.RequestedRevision || goal.ExecutionAuthorizedRevision != goal.RequestedRevision ||
		!workGoalMatches(item, chat.ID, goal) {
		return true
	}
	if goal.Mode != "muxterm-work" && (goal.NativeGoal == nil || !workGoalAchievedState(goal.State) || !workGoalAchievedState(goal.NativeGoal.State)) {
		return true
	}
	acknowledged := latestAcknowledgedWorkGoalControl(goal)
	return slices.ContainsFunc(goal.Receipts, func(receipt goalReceipt) bool {
		return receipt.Revision == goal.RequestedRevision && !receipt.At.Before(acknowledged) &&
			(receipt.Status == "dispatching" || receipt.Status == "uncertain")
	})
}

// Called with h.mu held. A report belongs to the Work and chat goal revisions
// that were current when the assigned worker submitted it.
func (h *sdkChatHost) bindWorkGoalResultLocked(item *sdkWorkItem, update *sdkWorkUpdate) {
	if update.Actor.Kind != "chat" || update.Actor.SessionID != item.OwnerSessionID ||
		update.ExpectedRevision == nil || strings.TrimSpace(update.Outcome) == "" || len(update.Evidence) == 0 ||
		item.Status != "active" && item.Status != "review" ||
		!workPlanComplete(item.Plan) {
		return
	}
	chat := h.chats[item.OwnerSessionID]
	if chat == nil || chat.Archived {
		return
	}
	goal, err := h.goals.update(*chat, nil)
	if err == nil && workGoalMatches(item, chat.ID, goal) {
		update.ResultWorkGoalRevision = item.GoalRevision
		update.ResultChatGoalRevision = goal.RequestedRevision
	}
}

// workGoalResultLocked checks the local evidence and authority needed before
// consulting the harness for the current goal result.
// A terminal native receipt ends Work recovery authority independently of an
// unrelated input's delivery uncertainty. It never authorizes another model turn.
func antigravityWorkTerminalReceipt(item *sdkWorkItem, chat *sdkChat, goal goalDocument) *goalObservation {
	if item == nil || chat == nil || chat.Harness != "antigravity" || item.Dispatch == nil || item.Dispatch.GoalMode != "native" ||
		workRecoveryChat(item) != chat.ID || goal.HumanPaused || goal.AgentPauseRevision != 0 || goal.RequestedRevision == 0 ||
		goal.AppliedRevision != goal.RequestedRevision || goal.ExecutionAuthorizedRevision != goal.RequestedRevision {
		return nil
	}
	candidate := *item
	candidate.OwnerSessionID = chat.ID
	if !workGoalMatches(&candidate, chat.ID, goal) {
		return nil
	}
	return persistedWorkAntigravityGoal(item.GoalCondition, goal, chat)
}

func antigravityWorkEndTurnVerified(item *sdkWorkItem, chat *sdkChat, goal goalDocument) bool {
	receipt := antigravityWorkTerminalReceipt(item, chat, goal)
	if receipt == nil {
		return false
	}
	raw := receipt.Event.Raw
	for depth := 0; depth < 2 && len(raw) > 0; depth++ {
		var metadata struct {
			StopReason string          `json:"stopReason"`
			Raw        json.RawMessage `json:"raw"`
		}
		if json.Unmarshal(raw, &metadata) != nil {
			return false
		}
		if metadata.StopReason == "end_turn" {
			return true
		}
		raw = metadata.Raw
	}
	return false
}

func (h *sdkChatHost) workGoalResultLocked(item *sdkWorkItem) (*sdkChat, goalDocument, *sdkWorkUpdate, string) {
	switch {
	case item == nil || trackingWork(item) || (item.Status != "active" && item.Status != "review"):
		return nil, goalDocument{}, nil, ""
	case item.HeldByHuman || item.Readiness == "held":
		return nil, goalDocument{}, nil, "Release the Work hold to allow automatic completion."
	case item.NeedsHuman || item.BlockedReason != "":
		return nil, goalDocument{}, nil, "Resolve the recorded Work blocker or human decision."
	case item.Status == "review" || item.ReviewerSessionID != "":
		return nil, goalDocument{}, nil, "Complete the required Work review."
	case item.GoalReplacement != nil:
		return nil, goalDocument{}, nil, "Resolve the pending Work goal replacement."
	case item.Readiness != "ready" || !workGoalDispatchAuthorized(item):
		return nil, goalDocument{}, nil, "Authorize the current filed Work goal."
	case item.Dispatch != nil && item.Dispatch.State != "claimed" && item.Dispatch.State != "sent":
		return nil, goalDocument{}, nil, "Resolve the worker dispatch before closing Work."
	case resolveWork(item) && !resolveAcceptanceReady(item):
		return nil, goalDocument{}, nil, "Verify the Resolve return independently and record its reference, verification and evidence."
	case len(h.workWaitingOnLocked(item)) != 0:
		return nil, goalDocument{}, nil, "Finish the prerequisite Work."
	}
	for _, step := range item.Plan {
		if step.Status == "blocked" {
			return nil, goalDocument{}, nil, "Resolve the blocked Work plan step: " + step.Title
		}
	}
	chat := h.chats[item.OwnerSessionID]
	if chat == nil || chat.Archived {
		return nil, goalDocument{}, nil, "Restore the assigned worker chat to verify its goal."
	}
	if chat.LastTurnOutcome == "cancelled" {
		return nil, goalDocument{}, nil, "Verify the goal after the cancelled worker turn."
	}
	if chat.State != "ready" && chat.State != "uncertain" {
		return nil, goalDocument{}, nil, "Wait for the worker turn to finish."
	}
	goal, err := h.goals.update(*chat, nil)
	if err != nil {
		return nil, goalDocument{}, nil, "Check the worker goal ledger. The current goal could not be read."
	}
	if chat.RecoveryChecking && !antigravityWorkEndTurnVerified(item, chat, goal) {
		return nil, goalDocument{}, nil, "Wait for the worker turn to finish."
	}
	if goal.HumanPaused || goal.AgentPauseRevision != 0 {
		return nil, goalDocument{}, nil, "Resume the paused worker goal when authorized."
	}
	if goal.RequestedRevision == 0 || goal.AppliedRevision != goal.RequestedRevision ||
		goal.ExecutionAuthorizedRevision != goal.RequestedRevision || !workGoalMatches(item, chat.ID, goal) {
		return nil, goalDocument{}, nil, "Confirm the worker has the current authorized Work goal."
	}
	managed := item.Dispatch != nil && item.Dispatch.GoalMode == "muxterm-work" && goal.Mode == "muxterm-work"
	if managed && !workPlanComplete(item.Plan) {
		return nil, goalDocument{}, nil, "Finish or skip the remaining Work plan steps."
	}
	acknowledgedAt := latestAcknowledgedWorkGoalControl(goal)
	for _, receipt := range goal.Receipts {
		if receipt.Revision == goal.RequestedRevision && (receipt.Status == "dispatching" || receipt.Status == "uncertain") &&
			!receipt.At.Before(acknowledgedAt) {
			return nil, goalDocument{}, nil, "Resolve the unconfirmed worker goal control."
		}
	}
	for i := len(item.Updates) - 1; i >= 0; i-- {
		update := &item.Updates[i]
		if update.ResultWorkGoalRevision == item.GoalRevision && update.ResultChatGoalRevision == goal.RequestedRevision &&
			update.Actor.SessionID == chat.ID && update.Outcome == item.Outcome {
			return chat, goal, update, ""
		}
		// These changes invalidate earlier delivery evidence.
		if update.Outcome != "" || update.OwnerSessionID != nil || update.Acceptance != nil || update.Brief != nil ||
			update.DependsOn != nil || update.ProjectIDs != nil ||
			update.PlanRequest != nil || len(update.StepUpdates) != 0 ||
			update.NeedsHuman != nil && *update.NeedsHuman ||
			update.BlockedReason != nil && *update.BlockedReason != "" ||
			update.Status == "blocked" || update.Status == "active" || update.Status == "open" {
			break
		}
	}
	if !managed {
		if item.CompletionError != "" {
			return chat, goal, nil, item.CompletionError
		}
		return chat, goal, nil, "Wait for an authoritative native goal-completion receipt."
	}
	return nil, goalDocument{}, nil, "Record an outcome and verification evidence for the current Work and chat goal revisions."
}

func latestAcknowledgedWorkGoalControl(goal goalDocument) time.Time {
	for i := len(goal.Receipts) - 1; i >= 0; i-- {
		receipt := goal.Receipts[i]
		if receipt.Revision == goal.RequestedRevision && receipt.Status == "acknowledged" {
			return receipt.At
		}
	}
	return time.Time{}
}

func (s *Server) reconcileWorkGoalCompletion(ctx context.Context) {
	h := s.sdkChats
	h.mu.Lock()
	ids := make([]string, 0)
	for id, item := range h.workItems {
		if chat, _, _, _ := h.workGoalResultLocked(item); chat != nil {
			ids = append(ids, id)
		}
	}
	h.mu.Unlock()
	for _, id := range ids {
		if ctx.Err() != nil {
			return
		}
		s.completeWorkGoal(ctx, id)
	}
}

func (s *Server) completeWorkGoal(ctx context.Context, id string) {
	h := s.sdkChats
	h.mu.Lock()
	item := h.workItems[id]
	chat, goal, report, _ := h.workGoalResultLocked(item)
	if chat == nil {
		h.mu.Unlock()
		return
	}
	if item.Dispatch != nil && item.Dispatch.GoalMode == "muxterm-work" && goal.Mode == "muxterm-work" {
		if goal.State == "active" || goal.State == "awaiting-review" || (goal.State == "uncertain" && chat.State == "ready") {
			h.saveAchievedWorkGoalLocked(item, report)
		}
		h.mu.Unlock()
		return
	}
	// Preserve recovery from pre-journal Antigravity receipts already stored
	// in the authoritative ledger. No adapter resume or model turn is needed.
	if chat.Harness == "antigravity" {
		if receipt := persistedWorkAntigravityGoal(item.GoalCondition, goal, chat); receipt != nil {
			raw, _ := json.Marshal(receipt)
			confirmed := *item
			confirmed.GoalObservation = &sdkWorkGoalObservation{EventID: receipt.Event.ID,
				State: "complete", Summary: receipt.Event.GoalSummary, At: receipt.Event.At}
			h.saveAchievedWorkGoalLocked(&confirmed, nativeWorkGoalReport(item, chat, goal, report,
				"persisted-agy-goal-marker", receipt.Event.GoalSummary, raw))
			h.mu.Unlock()
			return
		}
	}
	if !supportsNativeGoalControl(chat.Harness) {
		h.mu.Unlock()
		return
	}
	chatCopy, workRevision := *chat, item.Revision
	h.mu.Unlock()

	// Ask the harness itself. An old event for an identical objective can
	// still reach the ledger after a replacement, and a missed event can
	// leave the ledger active after the native goal has actually completed.
	probeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	result, err := h.call(probeCtx, "goal-snapshot", map[string]any{"sessionId": chatCopy.ID, "goalControlVersion": nativeWorkGoalControlVersion(goal), "revision": goal.RequestedRevision, "harness": chatCopy.Harness, "nativeId": chatCopy.NativeID, "cwd": chatCopy.ProjectPath})
	if err != nil && (chatCopy.Harness == "codex" || chatCopy.Harness == "copilot") {
		if err := h.resume(context.WithValue(probeCtx, nativeGoalRecoveryContextKey{}, true), &chatCopy); err != nil {
			h.recordWorkGoalCompletionError(id, workRevision, chatCopy, goal.ControlVersion, "Could not reattach to verify native goal completion: "+err.Error())
			return
		}
		result, err = h.call(probeCtx, "goal-snapshot", map[string]any{"sessionId": chatCopy.ID, "goalControlVersion": nativeWorkGoalControlVersion(goal), "revision": goal.RequestedRevision, "harness": chatCopy.Harness, "nativeId": chatCopy.NativeID, "cwd": chatCopy.ProjectPath})
	}
	var snapshot struct {
		At                 time.Time `json:"at"`
		GoalEpoch          string    `json:"goalEpoch"`
		GoalNativeID       string    `json:"goalNativeId"`
		Goal               string    `json:"goal"`
		GoalState          string    `json:"goalState"`
		GoalSummary        string    `json:"goalSummary"`
		GoalReason         string    `json:"goalReason"`
		NativeID           string    `json:"nativeId"`
		GoalControlVersion *int      `json:"goalControlVersion"`
		Raw                struct {
			Revision int    `json:"revision"`
			Source   string `json:"source"`
		} `json:"raw"`
	}
	if err == nil {
		err = json.Unmarshal(result, &snapshot)
	}
	if err == nil && snapshot.Goal != item.GoalCondition {
		err = fmt.Errorf("native goal snapshot does not match the filed condition")
	}
	if err != nil {
		h.recordWorkGoalCompletionError(id, workRevision, chatCopy, goal.ControlVersion, "Could not verify native goal completion: "+err.Error())
		return
	}
	h.recordWorkGoalCompletionError(id, workRevision, chatCopy, goal.ControlVersion, "")
	if !workGoalAchievedState(snapshot.GoalState) {
		return
	}
	// Event-only adapters return a durable receipt rather than a live native
	// query. Require its original revision and control fence, never a fresh
	// attribution of an old event to a same-text replacement goal.
	if chatCopy.Harness == "claude" {
		// This is a fresh SDK import of the native transcript, not a cached
		// activation receipt. Require the current native goal identity and
		// an evaluator timestamp at least as fresh as the adopted goal.
		if goal.NativeGoal == nil || snapshot.GoalNativeID != chatCopy.NativeID || snapshot.At.Before(goal.NativeGoal.At) ||
			goal.NativeGoal.Epoch != "" && snapshot.GoalEpoch != goal.NativeGoal.Epoch || snapshot.Raw.Source != "claude-goal-transcript" {
			return
		}
	} else if chatCopy.Harness != "codex" && chatCopy.Harness != "copilot" {
		sources := map[string]string{"claude": "claude-goal-transcript", "antigravity": "agy-acp-marker", "amplifier": "loop-live-goal"}
		if snapshot.NativeID != chatCopy.NativeID || snapshot.GoalControlVersion == nil ||
			*snapshot.GoalControlVersion != nativeWorkGoalControlVersion(goal) || snapshot.Raw.Revision != goal.RequestedRevision ||
			snapshot.Raw.Source != sources[chatCopy.Harness] {
			return
		}
	}
	h.mu.Lock()
	item = h.workItems[id]
	chat, current, report, _ := h.workGoalResultLocked(item)
	if chat == nil || item.Revision != workRevision || chat.ID != chatCopy.ID || chat.NativeID != chatCopy.NativeID ||
		chat.LastTurnEventID != chatCopy.LastTurnEventID || !chat.TurnStartedAt.Equal(chatCopy.TurnStartedAt) ||
		current.ControlVersion != goal.ControlVersion ||
		(current.Version != goal.Version && current.State != snapshot.GoalState) {
		h.mu.Unlock()
		return
	}
	summary := snapshot.GoalSummary
	if strings.TrimSpace(summary) == "" {
		summary = snapshot.GoalReason
	}
	verifiedReport := nativeWorkGoalReport(item, chat, current, report, "native-goal-snapshot", summary, result)
	confirmed := *item
	if confirmed.GoalObservation == nil || confirmed.GoalObservation.State != snapshot.GoalState {
		confirmed.GoalObservation = &sdkWorkGoalObservation{EventID: "native-goal-snapshot:" + verifiedReport.ID,
			State: snapshot.GoalState, Summary: snapshot.GoalSummary, At: time.Now().UTC()}
	}
	saved := h.saveAchievedWorkGoalLocked(&confirmed, verifiedReport)
	h.mu.Unlock()
	if saved && current.State != snapshot.GoalState {
		h.appendEvent(sdkEvent{SessionID: chatCopy.ID, Type: "goal.snapshot", Goal: &snapshot.Goal,
			GoalState: snapshot.GoalState, GoalControlVersion: &current.ControlVersion})
	}
}

func (h *sdkChatHost) saveAchievedWorkGoalLocked(item *sdkWorkItem, report *sdkWorkUpdate) bool {
	copy := *item
	copy.Status = "done"
	copy.Outcome = report.Outcome
	copy.CompletionError = ""
	copy.Plan = slices.Clone(item.Plan)
	changes := []sdkWorkStepChange{}
	for i := range copy.Plan {
		if copy.Plan[i].Status == "pending" || copy.Plan[i].Status == "in_progress" {
			copy.Plan[i].Status = "done"
			changes = append(changes, sdkWorkStepChange{ID: copy.Plan[i].ID, Status: "done"})
		}
	}
	copy.NextAction = ""
	copy.Revision++
	copy.UpdatedAt = time.Now().UTC()
	update := sdkWorkUpdate{
		ID: sdkID(), ClientRef: "work-goal-complete:" + report.ID, At: copy.UpdatedAt,
		Actor: sdkWorkActor{Kind: "external-tool"}, SessionID: item.OwnerSessionID,
		Summary: "Filed Work goal achieved", Status: "done", Outcome: report.Outcome,
		Evidence: slices.Clone(report.Evidence), StepUpdates: changes,
		ResultWorkGoalRevision: report.ResultWorkGoalRevision, ResultChatGoalRevision: report.ResultChatGoalRevision,
	}
	if len(changes) != 0 {
		update.PlanBefore = slices.Clone(item.Plan)
		update.PlanAfter = slices.Clone(copy.Plan)
		update.PlanReason = "Reconciled from the achieved current authorized filed goal; native completion is the execution contract."
	}
	update.JobEvent = newJobWorkEvent(&copy, &update)
	copy.Updates = append(slices.Clone(item.Updates), update)
	if err := h.saveWorkLocked(&copy); err != nil {
		log.Printf("complete achieved Work goal %s: %v", item.ID, err)
		return false
	}
	return true
}

// Harness status spelling is part of its receipt contract. Copilot's terminal
// success is "completed"; "ended" is deliberately not a success receipt.
func workGoalAchievedState(state string) bool {
	return state == "complete" || state == "completed" || state == "achieved"
}

// Called only after verifying native success under the current authority fence.
// The native receipt documents achievement even when the worker omitted its
// separate report. Never manufacture success from assistant text or turn end.
func nativeWorkGoalReport(item *sdkWorkItem, chat *sdkChat, goal goalDocument, report *sdkWorkUpdate, source, summary string, raw json.RawMessage) *sdkWorkUpdate {
	result := sdkWorkUpdate{ID: sdkID(), Outcome: strings.TrimSpace(summary),
		ResultWorkGoalRevision: item.GoalRevision, ResultChatGoalRevision: goal.RequestedRevision}
	if report != nil {
		result.Outcome = report.Outcome
		result.Evidence = slices.Clone(report.Evidence)
	}
	if result.Outcome == "" {
		result.Outcome = "Native " + chat.Harness + " verified the filed condition:\n\n" + item.GoalCondition
	}
	receipt, _ := json.Marshal(map[string]any{"source": source, "harness": chat.Harness, "sessionId": chat.ID,
		"nativeId": chat.NativeID, "workGoalRevision": item.GoalRevision, "chatGoalRevision": goal.RequestedRevision,
		"controlVersion": goal.ControlVersion, "nativeReceipt": raw})
	result.Evidence = append(result.Evidence, fmt.Sprintf("Verified current authorized goal completion: %s", receipt))
	return &result
}

// Diagnostic metadata, like GoalObservation, does not advance the Work revision.
// A failed probe remains retryable and never changes a hold or starts a goal.
func (h *sdkChatHost) recordWorkGoalCompletionError(id string, revision int, chat sdkChat, controlVersion int, detail string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	item := h.workItems[id]
	current := h.chats[chat.ID]
	if item == nil || item.Revision != revision || item.OwnerSessionID != chat.ID ||
		current == nil || current.NativeID != chat.NativeID || item.CompletionError == detail {
		return
	}
	goal, err := h.goals.update(*current, nil)
	if err != nil || goal.ControlVersion != controlVersion || !workGoalMatches(item, chat.ID, goal) {
		return
	}
	copy := *item
	copy.CompletionError = detail
	if err := h.saveWorkLocked(&copy); err != nil {
		log.Printf("record Work goal completion check %s: %v", id, err)
	}
}

// Metadata never commands the harness; retain the actual controller fence for saving.
func nativeWorkGoalControlVersion(goal goalDocument) int { return nativeGoalControlVersion(goal) }

// Legacy CLI markers did not carry controlVersion. They are usable only for
// the single initial acknowledged activation of this revision, before any
// later non-evidence control. New markers must match their original fence.
func persistedWorkAntigravityGoal(condition string, goal goalDocument, chat *sdkChat) *goalObservation {
	acknowledged := latestAcknowledgedWorkGoalControl(goal)
	if acknowledged.IsZero() {
		return nil
	}
	for i := len(goal.Observations) - 1; i >= 0; i-- {
		observation := &goal.Observations[i]
		event := observation.Event
		if event.Type != "goal.snapshot" && event.Type != "goal.progress" {
			continue
		}
		if event.GoalState != "complete" || event.Goal == nil || *event.Goal != condition ||
			observation.NativeID != chat.NativeID || !event.At.After(acknowledged) {
			return nil
		}
		var marker struct {
			Revision int    `json:"revision"`
			Source   string `json:"source"`
		}
		if json.Unmarshal(event.Raw, &marker) != nil {
			return nil
		}
		if marker.Source == "" {
			// Observational reads retain the native snapshot inside raw.
			var snapshot struct {
				Raw json.RawMessage `json:"raw"`
			}
			if json.Unmarshal(event.Raw, &snapshot) != nil || json.Unmarshal(snapshot.Raw, &marker) != nil {
				return nil
			}
		}
		if marker.Revision != goal.RequestedRevision || marker.Source != "agy-acp-marker" {
			return nil
		}
		if event.GoalControlVersion != nil {
			if *event.GoalControlVersion != nativeWorkGoalControlVersion(goal) {
				return nil
			}
		} else {
			controls := 0
			for _, receipt := range goal.Receipts {
				if receipt.Revision != goal.RequestedRevision || receipt.Action == "evidence" || receipt.Action == "propose" {
					continue
				}
				if receipt.At.After(acknowledged) {
					return nil
				}
				if receipt.Status == "acknowledged" {
					controls++
				}
			}
			if controls != 1 {
				return nil
			}
		}
		return observation
	}
	return nil
}
