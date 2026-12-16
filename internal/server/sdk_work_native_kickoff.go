package server

import (
	"context"
	"log"
	"slices"
	"strings"
	"time"
)

// The native goal operation is the only start signal for this Work path.
// Its ledger receipt precedes native invocation, so an absent receipt allows
// a retry while a pending or uncertain receipt can only be observed.
func (s *Server) reconcileNativeWorkKickoff(ctx context.Context, id string) {
	h := s.sdkChats
	h.mu.Lock()
	item := h.workItems[id]
	if item == nil || item.Dispatch == nil || item.Dispatch.GoalMode != "native" ||
		!(workStarting(item) || awaitingLateWorkKickoff(item)) {
		h.mu.Unlock()
		return
	}
	dispatch := *item.Dispatch
	worker := h.chats[dispatch.SessionID]
	if worker == nil || worker.Archived {
		if awaitingLateWorkKickoff(item) {
			h.mu.Unlock()
			return
		}
		state, detail := "failed", "The selected chat is missing or archived."
		if dispatch.KickoffAttempts > 0 {
			state, detail = "uncertain", "Native goal activation could not be confirmed. The selected chat is missing or archived."
		}
		result, err := h.finishWorkDispatchLocked(id, dispatch.ClientRef, state, detail)
		h.mu.Unlock()
		if err == nil {
			h.notifyWorkKickoffFailure(result)
		} else {
			log.Printf("record native Work kickoff failure %s: %v", id, err)
		}
		return
	}
	chat := *worker
	goal, err := h.goals.update(chat, nil)
	if err != nil {
		h.mu.Unlock()
		log.Printf("read native Work kickoff receipt %s: %v", id, err)
		return
	}
	receiptID := "work-start-goal:" + id + ":" + dispatch.ClientRef
	index := slices.IndexFunc(goal.Receipts, func(receipt goalReceipt) bool { return receipt.ID == receiptID })
	// A human may amend the selected assignment before its first activation
	// settles. Observe that exact replacement instead of replaying kickoff.
	for i := len(goal.Receipts) - 1; i >= 0; i-- {
		receipt := goal.Receipts[i]
		if receipt.WorkID == item.ID && receipt.WorkGoalRevision == item.GoalRevision &&
			receipt.WorkAssignmentRevision == dispatch.AssignmentRevision && receipt.Action == "set" &&
			strings.HasPrefix(receipt.ID, "work-replace:"+item.ID+":") {
			index, receiptID = i, receipt.ID
			break
		}
	}
	if index >= 0 && nativeWorkStartObserved(item, goal, goal.Receipts[index]) &&
		goal.Receipts[index].Status != "acknowledged" && goal.Receipts[index].Status != "observed" {
		// Reconcile receipt metadata, never goal authority or control. Keep
		// the original failed acknowledgement and its diagnostics inspectable.
		confirmed, saveErr := h.goals.update(chat, func(current *goalDocument) error {
			if current.Version != goal.Version || current.ControlVersion != goal.ControlVersion || current.RequestedRevision != goal.RequestedRevision {
				return errGoalConflict
			}
			for i := range current.Receipts {
				receipt := &current.Receipts[i]
				if receipt.ID != receiptID {
					continue
				}
				// Mutation callbacks omit migrated observation history. Reuse
				// the full read only under the exact durable version fence.
				proof := *current
				proof.Observations = goal.Observations
				if !nativeWorkStartObserved(item, proof, *receipt) {
					return errGoalConflict
				}
				if receipt.ReconciledFrom == "" {
					receipt.ReconciledFrom = receipt.Status
				}
				receipt.Status = "observed"
				receipt.Detail += " Matching authoritative native generation subsequently confirmed startup; no control was replayed."
				receipt.Evidence = append(slices.Clone(receipt.Evidence), "Matched Work "+item.ID+" dispatch "+dispatch.ClientRef+" to its current native generation.")
				return nil
			}
			return errGoalConflict
		})
		if saveErr != nil {
			h.mu.Unlock()
			log.Printf("reconcile native Work receipt %s: %v", id, saveErr)
			return
		}
		goal = confirmed
	}
	if awaitingLateWorkKickoff(item) {
		if index >= 0 && nativeWorkStartObserved(item, goal, goal.Receipts[index]) {
			h.recoverLateWorkKickoffLocked(item)
		}
		h.mu.Unlock()
		return
	}
	elapsed := time.Since(dispatch.UpdatedAt)
	accessGate := recoveryNeedsAccess(dispatch.Detail)
	if index >= 0 {
		accessGate = accessGate || recoveryNeedsAccess(goal.Receipts[index].Detail)
	}
	if index >= 0 && goal.State == "uncertain" && !goal.HumanPaused && !accessGate &&
		goal.Receipts[index].Status != "unsupported" && (chat.Harness == "codex" || chat.Harness == "copilot") {
		// A pending native mutation is observed, never activated again. Time
		// offline only changes probe cadence; it cannot create a human gate.
		if elapsed < time.Minute {
			h.mu.Unlock()
			return
		}
		next := *item
		dispatch.UpdatedAt = time.Now().UTC()
		next.Dispatch = &dispatch
		if err := h.saveWorkLocked(&next); err != nil {
			h.mu.Unlock()
			log.Printf("reserve native Work observation %s: %v", id, err)
			return
		}
		h.mu.Unlock()
		inspect, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		if err := h.resume(context.WithValue(inspect, nativeGoalRecoveryContextKey{}, true), &chat); err != nil {
			log.Printf("observe native Work kickoff %s: %v", id, err)
			h.mu.Lock()
			if current := h.workItems[id]; workStarting(current) && current.Dispatch.ClientRef == dispatch.ClientRef {
				copy := *current
				outcome := *current.Dispatch
				outcome.Detail = sdkTail(err.Error(), 4096)
				copy.Dispatch = &outcome
				_ = h.saveWorkLocked(&copy)
			}
			h.mu.Unlock()
		}
		return
	}
	state, detail := "", ""
	switch {
	case index >= 0 && nativeWorkStartObserved(item, goal, goal.Receipts[index]):
		state = "sent"
	case accessGate || index >= 0 && (goal.Receipts[index].Status == "unsupported" || elapsed >= 4*time.Minute):
		state, detail = "uncertain", "Native goal activation could not be confirmed. Open the selected chat and inspect its goal before resolving this dispatch."
	case index < 0 && dispatch.KickoffAttempts >= maxWorkKickoffAttempts && elapsed >= time.Minute && !automaticRecoveryFailure(dispatch.Detail):
		state, detail = "failed", "The selected native goal could not be started after three attempts."
	}
	if state != "" {
		result, err := h.finishWorkDispatchLocked(id, dispatch.ClientRef, state, detail)
		h.mu.Unlock()
		if err != nil {
			log.Printf("reconcile native Work kickoff %s: %v", id, err)
		} else if state != "sent" {
			h.notifyWorkKickoffFailure(result)
		}
		return
	}
	if index >= 0 {
		h.mu.Unlock()
		return
	}
	if goal.HumanPaused || !h.workKickoffEligibleLocked(item) ||
		dispatch.KickoffAttempts >= maxWorkKickoffAttempts && !automaticRecoveryFailure(dispatch.Detail) || elapsed < time.Duration(min(dispatch.KickoffAttempts, 4))*15*time.Second {
		h.mu.Unlock()
		return
	}
	copy := *item
	dispatch.KickoffAttempts++
	dispatch.UpdatedAt = time.Now().UTC()
	copy.Dispatch = &dispatch
	if copy.OwnerSessionID == "" {
		// Older servers persisted this reservation before binding an owner.
		assignWorkWorker(&copy, &dispatch)
		copy.Revision++
		copy.UpdatedAt = dispatch.UpdatedAt
	}
	if err := h.saveWorkLocked(&copy); err != nil {
		h.mu.Unlock()
		log.Printf("reserve native Work kickoff %s: %v", id, err)
		return
	}
	h.mu.Unlock()

	_, err = s.installWorkGoal(chat.ID, &copy)
	if err != nil {
		h.mu.Lock()
		if current := h.workItems[id]; workStarting(current) &&
			current.Dispatch.ClientRef == dispatch.ClientRef && current.Dispatch.State == "starting" {
			next := *current
			outcome := *current.Dispatch
			outcome.Detail = sdkTail(err.Error(), 4096)
			next.Dispatch = &outcome
			if saveErr := h.saveWorkLocked(&next); saveErr != nil {
				log.Printf("record native Work kickoff attempt %s: %v", id, saveErr)
			}
		}
		h.mu.Unlock()
	}
}

func nativeWorkStartObserved(item *sdkWorkItem, goal goalDocument, receipt goalReceipt) bool {
	if item.Dispatch == nil || goal.ChatID != item.Dispatch.SessionID ||
		item.Dispatch.WorkGoalRevision != item.GoalRevision ||
		(receipt.ID != "work-start-goal:"+item.ID+":"+item.Dispatch.ClientRef &&
			!(strings.HasPrefix(receipt.ID, "work-replace:"+item.ID+":") && receipt.WorkID == item.ID && receipt.WorkGoalRevision == item.GoalRevision && receipt.WorkAssignmentRevision == item.Dispatch.AssignmentRevision)) || receipt.Action != "set" ||
		receipt.At.Before(item.Dispatch.CreatedAt) ||
		(receipt.WorkID != "" && (receipt.WorkID != item.ID || receipt.WorkAssignmentRevision != item.Dispatch.AssignmentRevision || receipt.WorkGoalRevision != item.GoalRevision)) ||
		goal.HumanPaused || goal.AgentPauseRevision != 0 || !slices.Contains([]string{"active", "continuing", "complete"}, goal.State) ||
		goal.ExecutionAuthorizedRevision != goal.RequestedRevision || !workGoalMatches(item, goal.ChatID, goal) ||
		receipt.Revision == 0 || !nativeWorkStartRevisionMatches(item, goal, receipt) || goal.AppliedRevision != goal.RequestedRevision ||
		receipt.Objective != item.GoalCondition {
		return false
	}
	if receipt.Status == "acknowledged" {
		return true
	}
	// NativeGoal is the ledger's authenticated, generation-checked projection.
	// Raw observation history can contain superseded or rejected events.
	observed := goal.NativeGoal
	return observed != nil && !observed.At.Before(receipt.At) && observed.Condition == item.GoalCondition &&
		(observed.State == "active" || observed.State == "continuing" || observed.State == "complete")
}

// Older ledgers can adopt an empty startup snapshot after a lost set ACK,
// then record the first real native generation as a new chat revision. This
// is not a Work goal edit. Recognize only that same-condition native lineage,
// with no intervening controls and the original observed native generation.
// Keep the ledger and its failed acknowledgement history unchanged.
func nativeWorkStartRevisionMatches(item *sdkWorkItem, goal goalDocument, receipt goalReceipt) bool {
	if receipt.Revision == goal.RequestedRevision {
		return true
	}
	native := goal.NativeGoal
	if receipt.Revision > goal.RequestedRevision || native == nil || native.NativeID == "" || native.CreatedAt == 0 || native.CreatedAt < receipt.At.Unix() {
		return false
	}
	original, current := false, false
	for _, revision := range goal.Revisions {
		if revision.Revision < receipt.Revision || revision.Revision > goal.RequestedRevision {
			continue
		}
		if revision.Condition != item.GoalCondition {
			return false
		}
		if revision.Revision == receipt.Revision {
			original = revision.Provenance == "filed-work:"+item.ID || revision.Provenance == "human-work-approval:"+item.ID
		} else if revision.Provenance != "native-harness:"+goal.Harness+":"+native.NativeID {
			return false
		}
		current = current || revision.Revision == goal.RequestedRevision
	}
	if !original || !current {
		return false
	}
	for _, control := range goal.Receipts {
		if control.ID != receipt.ID && !control.At.Before(receipt.At) && control.Action != "evidence" && control.Action != "propose" {
			return false
		}
	}
	var first *sdkEvent
	for i := range goal.Observations {
		observation := &goal.Observations[i]
		event := &observation.Event
		if observation.NativeID != native.NativeID || event.At.Before(receipt.At) ||
			(event.Type != "goal.snapshot" && event.Type != "goal.progress") || event.Goal == nil || *event.Goal == "" {
			continue
		}
		if first == nil || event.At.Before(first.At) {
			first = event
		}
	}
	return first != nil && *first.Goal == item.GoalCondition && first.GoalNativeID == native.NativeID &&
		first.GoalCreatedAt == native.CreatedAt && first.GoalEpoch == native.Epoch
}
