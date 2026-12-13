package server

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Native observations arrive only over the authenticated harness transport.
// Source identifies an adapter attachment; sequence orders observations within
// it. A new attachment must first be installed by session.started.
type nativeGoalAuthority struct {
	NativeID  string    `json:"nativeId"`
	SourceID  string    `json:"sourceId,omitempty"`
	Epoch     string    `json:"epoch,omitempty"`
	CreatedAt int64     `json:"createdAt,omitempty"`
	Sequence  uint64    `json:"sequence,omitempty"`
	At        time.Time `json:"at"`
	Condition string    `json:"condition"`
	State     string    `json:"state"`
	WorkIDs   []string  `json:"workIds,omitempty"`
}

type nativeGoalObservationContextKey struct{}

type nativeWorkGoalBinding struct {
	Mode          string `json:"mode,omitempty"`
	ChatID        string `json:"chatId"`
	NativeID      string `json:"nativeId"`
	ChatRevision  int    `json:"chatRevision"`
	ConditionHash string `json:"conditionHash"`
}

func currentGoalCondition(document goalDocument) string {
	for i := len(document.Revisions) - 1; i >= 0; i-- {
		if document.Revisions[i].Revision == document.RequestedRevision {
			return document.Revisions[i].Condition
		}
	}
	return ""
}

// Proposals and evidence do not command the harness. Older ledgers advanced
// their controller fence for this metadata; retain that monotonic fence while
// matching observations to the last actual control of the current condition.
func nativeGoalControlVersion(document goalDocument) int {
	var lastControl time.Time
	for i := len(document.Receipts) - 1; i >= 0; i-- {
		receipt := document.Receipts[i]
		if receipt.Action == "evidence" || receipt.Action == "propose" || receipt.Revision != document.RequestedRevision {
			continue
		}
		if receipt.ControlVersion > 0 {
			if receipt.ControlVersion <= document.ControlVersion {
				return receipt.ControlVersion
			}
			return document.ControlVersion
		}
		lastControl = receipt.At
		break
	}
	version := document.ControlVersion
	if !lastControl.IsZero() {
		for _, receipt := range document.Receipts {
			if (receipt.Action == "evidence" || receipt.Action == "propose") && receipt.Status == "recorded" && receipt.ControlVersion == 0 &&
				(receipt.Revision == document.RequestedRevision || receipt.Action == "propose" && receipt.Revision == 0) && receipt.At.After(lastControl) {
				version--
			}
		}
	}
	if version < 1 {
		return document.ControlVersion
	}
	return version
}

func adoptNativeGoal(chat *sdkChat, document *goalDocument, event sdkEvent) bool {
	if document.Mode == "muxterm-work" || event.GoalState == "" {
		return false
	}
	if event.Goal == nil {
		// Some adapters report a status-only progress notification. It cannot
		// introduce or clear an objective, but can update the known goal state.
		if event.Type != "goal.progress" || document.NativeGoal == nil {
			return false
		}
		condition := document.NativeGoal.Condition
		event.Goal = &condition
	}
	if event.GoalNativeID != "" && event.GoalNativeID != chat.NativeID {
		return false
	}
	if event.GoalSourceID != "" && event.GoalSourceID != chat.GoalSourceID {
		return false
	}
	controlVersion := nativeGoalControlVersion(*document)
	if event.GoalControlVersion != nil && *event.GoalControlVersion != controlVersion {
		return false
	}
	previous := document.NativeGoal
	retainAuthority := false
	if previous != nil && previous.NativeID == chat.NativeID {
		if event.At.Before(previous.At) {
			if previous.Condition != *event.Goal || previous.State != event.GoalState || previous.Epoch != event.GoalEpoch || previous.CreatedAt != event.GoalCreatedAt {
				return false
			}
			// An exact retained fact can confirm a late control receipt. Keep
			// the newer authority fence; do not invent fresh native progress.
			retainAuthority = true
		}
		if event.GoalSourceID != "" && previous.SourceID == event.GoalSourceID && event.GoalSequence <= previous.Sequence {
			return false
		}
	}
	latestControlID := ""
	for i := len(document.Receipts) - 1; i >= 0; i-- {
		receipt := document.Receipts[i]
		if receipt.Revision == document.RequestedRevision && receipt.Action != "evidence" && receipt.Action != "propose" {
			latestControlID = receipt.ID
			break
		}
	}
	pending, pendingObjective := false, false
	for _, receipt := range document.Receipts {
		if receipt.ID == latestControlID && receipt.Status == "uncertain" && (receipt.Action == "set" || receipt.Action == "approve") {
			pendingObjective = true
		}
		if receipt.Status != "dispatching" {
			continue
		}
		pending = true
		pendingObjective = pendingObjective || receipt.Action == "set" || receipt.Action == "approve"
	}
	observed := &nativeGoalAuthority{NativeID: chat.NativeID, SourceID: event.GoalSourceID, Epoch: event.GoalEpoch, CreatedAt: event.GoalCreatedAt, Sequence: event.GoalSequence, At: event.At, Condition: *event.Goal, State: event.GoalState}
	if retainAuthority {
		copy := *previous
		observed = &copy
	}
	if previous != nil {
		observed.WorkIDs = slices.Clone(previous.WorkIDs)
	}
	document.NativeGoal = observed
	document.Harness = chat.Harness
	document.State = event.GoalState
	document.Gap = goalCapabilityGap(chat.Harness)
	// A pending set still names the requested target until its acknowledgement.
	// The observed state stays visible, without fabricating an applied revision.
	if pendingObjective && *event.Goal != currentGoalCondition(*document) {
		document.AppliedRevision = 0
		return true
	}
	newGeneration := previous != nil && (previous.NativeID != chat.NativeID || previous.State == "cleared" || previous.Epoch != "" && event.GoalEpoch != "" && previous.Epoch != event.GoalEpoch || previous.CreatedAt != 0 && event.GoalCreatedAt != 0 && previous.CreatedAt != event.GoalCreatedAt)
	// Native pause/resume commands may rotate their transcript epoch. An exact
	// current control binding is not a new human condition revision.
	var binding struct {
		Source   string `json:"source"`
		Revision int    `json:"revision"`
	}
	_ = json.Unmarshal(event.Raw, &binding)
	if binding.Source == "" {
		var wrapped struct {
			Raw json.RawMessage `json:"raw"`
		}
		if json.Unmarshal(event.Raw, &wrapped) == nil {
			_ = json.Unmarshal(wrapped.Raw, &binding)
		}
	}
	boundControl := event.GoalControlVersion != nil && *event.GoalControlVersion == controlVersion && binding.Source == "claude-goal-transcript" && binding.Revision == document.RequestedRevision
	if *event.Goal != "" && (*event.Goal != currentGoalCondition(*document) || newGeneration && !pending && !pendingObjective && !boundControl) {
		document.RequestedRevision++
		document.Revisions = append(document.Revisions, goalRevision{Revision: document.RequestedRevision, Condition: *event.Goal,
			Provenance: "native-harness:" + chat.Harness + ":" + chat.NativeID, At: event.At})
		if !pending {
			document.ControlVersion++
		}
		document.ExecutionAuthorizedRevision = document.RequestedRevision
		document.AgentPauseRevision = 0
	}
	document.AppliedRevision = 0
	if *event.Goal != "" {
		document.AppliedRevision = document.RequestedRevision
	}
	// Antigravity exposes native cancellation, not a persistent pause. Keep
	// NativeGoal.State as observed; the application hold is separate policy.
	if chat.Harness == "antigravity" && (event.GoalState == "cancelled" || event.GoalState == "complete") && event.GoalControlVersion != nil {
		projectionVersion := nativeGoalControlVersion(*document)
		for index := len(document.Receipts) - 1; index >= 0; index-- {
			receipt := document.Receipts[index]
			if receipt.Action == "evidence" || receipt.Action == "propose" || receipt.ControlVersion != projectionVersion || receipt.Revision != document.RequestedRevision {
				continue
			}
			if receipt.Action == "pause" && (document.HumanPaused || document.AgentPauseRevision == document.RequestedRevision) {
				document.State = "paused"
			} else if receipt.Action == "clear" {
				document.State, document.AppliedRevision = "cleared", 0
			}
			break
		}
	}
	if !pending {
		for i := range document.Receipts {
			receipt := &document.Receipts[i]
			legacyFailure := receipt.Status == "failed" && strings.Contains(receipt.Detail, "A subsequent native snapshot reports a different goal/state; no command was replayed.")
			clearRecovery := receipt.Action == "clear" && receipt.Status == "observed" && (document.HumanPaused || document.AgentPauseRevision > 0)
			if (receipt.Status != "uncertain" && !legacyFailure && !clearRecovery) || receipt.ID != latestControlID || event.At.Before(receipt.At) {
				continue
			}
			matches := receipt.Revision == document.RequestedRevision
			switch receipt.Action {
			case "set", "approve":
				matches = matches && receipt.Objective == *event.Goal
			case "pause":
				matches = matches && document.State == "paused"
			case "clear":
				matches = matches && document.State == "cleared"
			case "resume", "start":
				matches = matches && (event.GoalState == "active" || event.GoalState == "continuing" || workGoalAchievedState(event.GoalState))
			default:
				continue
			}
			if matches {
				receipt.Status = "observed"
				if !clearRecovery {
					receipt.Detail += " Current native state was subsequently observed; the original acknowledgement was unavailable."
				}
				if receipt.Action == "clear" && receipt.ControlVersion == controlVersion && event.GoalControlVersion != nil && *event.GoalControlVersion == controlVersion {
					confirmed := event.GoalState == "cleared" && *event.Goal == ""
					if chat.Harness == "antigravity" {
						var proof struct {
							Source     string `json:"source"`
							Action     string `json:"action"`
							Revision   int    `json:"revision"`
							StopReason string `json:"stopReason"`
						}
						_ = json.Unmarshal(event.Raw, &proof)
						if proof.Source == "" {
							var wrapped struct {
								Raw json.RawMessage `json:"raw"`
							}
							if json.Unmarshal(event.Raw, &wrapped) == nil {
								_ = json.Unmarshal(wrapped.Raw, &proof)
							}
						}
						confirmed = slices.Contains([]string{"cancelled", "complete"}, event.GoalState) && *event.Goal == currentGoalCondition(*document) && proof.Source == "agy-acp-goal-hold" && proof.Action == "clear" && proof.Revision == document.RequestedRevision && proof.StopReason == "end_turn"
					}
					if confirmed {
						document.AgentPauseRevision = 0
						if strings.HasPrefix(receipt.Actor, "human") {
							document.HumanPaused = false
						}
					}
				}
			}
			// An earlier active/paused snapshot can precede a slow native
			// control's completion. A mismatch is not proof that it failed.
		}
		// Only the existing current Clear intent supplies hold-release authority;
		// native observation supplies its confirmation, never a new decision.
		if document.State != "paused" {
			document.AgentPauseRevision = 0
		}
	}
	return true
}

// Probe without setting a goal or admitting an agent turn. The captured control
// fence prevents a slow read from superseding a concurrent browser command.
func (h *sdkChatHost) refreshNativeGoal(ctx context.Context, chat sdkChat) error {
	h.mu.Lock()
	current := h.chats[chat.ID]
	if current == nil || current.Archived || current.NativeID != chat.NativeID || current.Harness != chat.Harness {
		h.mu.Unlock()
		return errGoalConflict
	}
	document, err := h.goals.currentState(*current)
	h.mu.Unlock()
	if err != nil || document.Mode == "muxterm-work" {
		return err
	}
	if chat.Harness == "deepseek" || chat.Harness == "opencode" {
		if gap := h.nativeGoalScopeGap(chat); gap != "" {
			return fmt.Errorf("%s", gap)
		}
		if chat.NativeID != "" && ctx.Value(nativeGoalObservationContextKey{}) != true {
			originalHarness, originalNativeID := chat.Harness, chat.NativeID
			if err := h.resume(context.WithValue(ctx, nativeGoalObservationContextKey{}, true), &chat); err != nil {
				return err
			}
			if chat.Harness != originalHarness || chat.NativeID != originalNativeID {
				return errGoalConflict
			}
		}
	}
	controlVersion := nativeGoalControlVersion(document)
	params := map[string]any{"sessionId": chat.ID, "harness": chat.Harness, "nativeId": chat.NativeID, "cwd": chat.ProjectPath, "revision": document.RequestedRevision, "goalControlVersion": controlVersion}
	started := time.Now().UTC()
	raw, err := h.call(ctx, "goal-snapshot", params)
	if err != nil && (chat.Harness == "codex" || chat.Harness == "copilot") {
		raw, err = h.call(ctx, "inspect-goal", params)
	}
	if err != nil {
		return err
	}
	var event sdkEvent
	if err = json.Unmarshal(raw, &event); err != nil {
		return err
	}
	if event.Goal == nil || event.GoalState == "" {
		return fmt.Errorf("native API returned no goal snapshot")
	}
	event.Type, event.SessionID, event.Raw = "goal.snapshot", chat.ID, raw
	if event.GoalNativeID == "" {
		event.GoalNativeID = chat.NativeID
	}
	if event.GoalControlVersion == nil {
		event.GoalControlVersion = &controlVersion
	}
	if event.At.IsZero() {
		event.At = started
	}
	// Reads of an unchanged goal only advance the ledger's freshness fence.
	// They do not emit a new streaming event and make browsers read again.
	h.mu.Lock()
	live := h.chats[chat.ID]
	latest, readErr := h.goals.currentState(chat)
	presentedGoal := *event.Goal
	if readErr == nil && latest.State == "cleared" {
		presentedGoal = ""
	}
	if readErr == nil && live != nil && live.NativeID == chat.NativeID && live.Harness == chat.Harness && latest.NativeGoal != nil &&
		latest.NativeGoal.Condition == *event.Goal && latest.NativeGoal.State == event.GoalState &&
		latest.NativeGoal.CreatedAt == event.GoalCreatedAt && latest.NativeGoal.Epoch == event.GoalEpoch && live.Goal == presentedGoal && live.GoalState == latest.State {
		h.observeGoalLocked(live, event)
		h.mu.Unlock()
		return nil
	}
	h.mu.Unlock()
	h.appendEvent(event)
	return nil
}

// Link an edit before its requested revision changes. Keep pending links until
// Work is durably synchronized, including after a crash between ledger and Work.
func (h *sdkChatHost) linkGoalWorkLocked(chatID string, document *goalDocument, previous goalDocument) {
	ids := slices.Clone(document.LinkedWorkIDs)
	if previous.NativeGoal != nil {
		ids = append(ids, previous.NativeGoal.WorkIDs...)
	}
	document.LinkedWorkIDs = nil
	for _, item := range h.workItems {
		if item.OwnerSessionID != chatID || item.Status == "cancelled" {
			continue
		}
		linked := slices.Contains(ids, item.ID) && item.Status != "done"
		pending := slices.Contains(document.PendingWorkIDs, item.ID)
		if linked || pending || workGoalMatches(item, chatID, previous) {
			document.LinkedWorkIDs = append(document.LinkedWorkIDs, item.ID)
		}
	}
	slices.Sort(document.LinkedWorkIDs)
}

// Runs under h.mu, after the ledger commit. The binding is persisted in the
// ledger before Work so a crash between these writes is repaired by the next
// native observation. A different owner/dispatch never inherits that binding.
func (h *sdkChatHost) syncGoalWorkScopeLocked(chat *sdkChat, document goalDocument, event sdkEvent) error {
	if document.Mode == "muxterm-work" || document.AppliedRevision != document.RequestedRevision || document.NativeGoal == nil {
		return nil
	}
	actor := sdkWorkActor{Kind: "native-harness", SessionID: chat.ID}
	controller := chat.Harness + " native goal"
	provenance := ""
	for _, revision := range document.Revisions {
		if revision.Revision == document.RequestedRevision {
			provenance = revision.Provenance
		}
	}
	if strings.HasPrefix(provenance, "human") {
		actor = sdkWorkActor{Kind: "human"}
	}
	for _, id := range document.LinkedWorkIDs {
		item := h.workItems[id]
		if item == nil || item.OwnerSessionID != chat.ID || item.Dispatch != nil && item.Dispatch.SessionID != chat.ID ||
			item.Status != "active" && item.Status != "blocked" && item.Status != "review" && item.Status != "done" {
			continue
		}
		condition := currentGoalCondition(document)
		if condition == "" {
			continue
		}
		bindingChanged := item.NativeGoal == nil || item.NativeGoal.Mode != document.Mode || item.NativeGoal.ChatID != chat.ID || item.NativeGoal.NativeID != chat.NativeID || item.NativeGoal.ChatRevision != document.RequestedRevision
		if condition == item.GoalCondition && !bindingChanged && item.GoalReplacement == nil {
			continue
		}
		changedRevision := condition != item.GoalCondition
		if changedRevision && !strings.HasPrefix(provenance, "human") {
			// Observing a different native objective cannot approve a new filed
			// Work scope. Keep its condition, revision and original binding.
			reason := "The native objective differs from this Work's filed condition. Human scope approval is required; the filed condition was preserved."
			if item.Status == "done" || item.Status == "blocked" && item.BlockedReason == reason {
				continue
			}
			copy := *item
			copy.Status, copy.BlockedReason, copy.NeedsHuman = "blocked", reason, true
			copy.NextAction = "Inspect the native objective and its effects, then explicitly approve the intended Work condition or restore the original native objective."
			copy.Revision++
			copy.UpdatedAt = time.Now().UTC()
			copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: fmt.Sprintf("native-scope-gap:%s:%d", chat.ID, document.RequestedRevision), At: copy.UpdatedAt, Actor: actor, Summary: "Native scope differs from filed Work", Status: "blocked", Text: reason + " Observed native condition: " + condition + ". " + copy.NextAction})
			if err := h.saveWorkLocked(&copy); err != nil {
				return err
			}
			continue
		}
		copy := *item
		copy.NativeConditionHash = workGoalHash(condition)
		copy.NativeGoal = &nativeWorkGoalBinding{Mode: document.Mode, ChatID: chat.ID, NativeID: chat.NativeID, ChatRevision: document.RequestedRevision, ConditionHash: workGoalHash(condition)}
		summary := "Linked Work to the current goal"
		if changedRevision {
			summary = "Updated Work from the current goal"
			copy.GoalCondition = condition
			copy.Brief, copy.Acceptance = condition, condition
			if copy.Status == "done" {
				copy.Status = "active"
			}
			copy.GoalRevision++
			copy.GoalFiledRevision = copy.GoalRevision
			copy.GoalObservation, copy.GoalCheck, copy.GoalReplacement = nil, nil, nil
			copy.CompletionError, copy.Outcome = "", ""
			copy.Progress = fmt.Sprintf("Goal %s: updated objective applied to this Work.", document.State)
		}
		copy.GoalReplacement = nil
		copy.Revision++
		copy.UpdatedAt = time.Now().UTC()
		if item.Dispatch != nil {
			dispatch := *item.Dispatch
			dispatch.WorkGoalRevision = copy.GoalRevision
			copy.Dispatch = &dispatch
		}
		update := sdkWorkUpdate{ID: sdkID(), ClientRef: fmt.Sprintf("native-goal:%s:%d", chat.ID, document.RequestedRevision),
			At: copy.UpdatedAt, Actor: actor, Summary: summary, GoalCondition: &copy.GoalCondition,
			Text: fmt.Sprintf("%s for thread %s applied goal revision %d via %s. Change provenance: %s. Previous condition preserved in Work history: %s", controller, chat.NativeID, document.RequestedRevision, event.ID, provenance, item.GoalCondition)}
		if changedRevision {
			update.Brief, update.Acceptance, update.Status = &copy.Brief, &copy.Acceptance, copy.Status
		}
		copy.Updates = append(slices.Clone(item.Updates), update)
		if err := h.saveWorkLocked(&copy); err != nil {
			return err
		}
	}
	if len(document.PendingWorkIDs) != 0 {
		_, err := h.goals.update(*chat, func(current *goalDocument) error {
			if current.RequestedRevision == document.RequestedRevision && current.ControlVersion == document.ControlVersion {
				current.PendingWorkIDs = nil
			}
			return nil
		})
		return err
	}
	return nil
}
