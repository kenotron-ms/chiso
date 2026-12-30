package server

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Archive is reversible, but its cancellation must not erase a preexisting
// blocker. This snapshot is never used to change a goal or dispatch a worker.
type sdkWorkArchiveState struct {
	Status        string `json:"status"`
	Outcome       string `json:"outcome,omitempty"`
	NextAction    string `json:"nextAction,omitempty"`
	BlockedReason string `json:"blockedReason,omitempty"`
	NeedsHuman    bool   `json:"needsHuman,omitempty"`
}

type workRestoreRequest struct {
	ClientRef        string `json:"clientRef"`
	ExpectedRevision int    `json:"expectedRevision"`
	OwnerSessionID   string `json:"ownerSessionId"`
	Reason           string `json:"reason"`
}

func (s *Server) handleSDKWorkArchiveRestore(w http.ResponseWriter, r *http.Request) {
	var req workRestoreRequest
	decoder := json.NewDecoder(io.LimitReader(r.Body, 16<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || strings.TrimSpace(req.ClientRef) == "" || len(req.ClientRef) > 256 || req.ExpectedRevision < 1 || req.OwnerSessionID == "" || strings.TrimSpace(req.Reason) == "" || len(req.Reason) > 4096 {
		http.Error(w, "clientRef, current expectedRevision, ownerSessionId and explicit recovery reason required", 400)
		return
	}
	h := s.sdkChats
	h.workSendMu.Lock()
	defer h.workSendMu.Unlock()
	h.mu.Lock()
	defer h.mu.Unlock()
	item := h.workItems[r.PathValue("id")]
	if item == nil {
		http.NotFound(w, r)
		return
	}
	actor := h.requestWorkActorLocked(r)
	if (actor.Kind == "chat" || actor.Kind == "remote-chat") && actor.SessionID != item.OwnerSessionID {
		http.Error(w, "only the current owner can recover archived Work", 403)
		return
	}
	if req.OwnerSessionID != item.OwnerSessionID {
		http.Error(w, "recovery must retain the current owner", 409)
		return
	}
	// Reconcile an accepted request before checking the now-stale revision or
	// lifecycle state. A retry never replays dispatch, goal control or effects.
	for _, prior := range item.Updates {
		if prior.ClientRef == req.ClientRef {
			if prior.Actor != actor || prior.ArchiveRestore == nil || *prior.ArchiveRestore != req {
				http.Error(w, "clientRef already used for different update", 409)
				return
			}
			writeSDKJSON(w, 200, item)
			return
		}
	}
	if req.ExpectedRevision != item.Revision {
		http.Error(w, "work item changed; refresh before recovering", 409)
		return
	}
	owner := h.chats[item.OwnerSessionID]
	if owner == nil || owner.Archived {
		http.Error(w, "restore the original owner chat before recovering Work", 409)
		return
	}
	// Check actual archive provenance, not just a caller-supplied outcome.
	archived := false
	for i := len(item.Updates) - 1; i >= 0; i-- {
		update := item.Updates[i]
		if update.Status != "" {
			archived = update.Status == "cancelled" && update.Actor.Kind == "human" && update.ClientRef == "archive:"+item.OwnerSessionID && update.Outcome == archivedByUser
			break
		}
	}
	if item.Status != "cancelled" || item.Outcome != archivedByUser || !archived {
		http.Error(w, "only archive-induced cancellation can be recovered", 409)
		return
	}
	copy := *item
	copy.Status, copy.Outcome = "active", ""
	if state := item.ArchiveState; state != nil {
		copy.Outcome, copy.NextAction = state.Outcome, state.NextAction
		copy.BlockedReason, copy.NeedsHuman = state.BlockedReason, state.NeedsHuman
		if state.Status == "blocked" {
			copy.Status = "blocked"
		}
	}
	// Tracking records do not authorize execution and need no native goal.
	// Scheduled Work retains the original filing and owner-goal admission.
	executionAuthorized := copy.Readiness == "ready" && !copy.HeldByHuman
	if !trackingWork(item) {
		goal, err := h.goals.update(*owner, nil)
		if err != nil {
			http.Error(w, "could not verify owner goal before recovery", 503)
			return
		}
		executionAuthorized = executionAuthorized && copy.GoalReplacement == nil && workGoalDispatchAuthorized(item) &&
			!goal.HumanPaused && goal.AgentPauseRevision == 0 && goal.State == "active" &&
			goal.RequestedRevision != 0 && goal.ExecutionAuthorizedRevision == goal.RequestedRevision &&
			goal.AppliedRevision == goal.RequestedRevision && workGoalMatches(item, owner.ID, goal)
	}
	if copy.Status != "blocked" && !executionAuthorized {
		copy.Status = "blocked"
		copy.BlockedReason = "Work recovered; existing authorization required."
		copy.NextAction = "Resolve existing holds or goal authorization."
		copy.NeedsHuman = true
	}
	if !trackingWork(item) && copy.Status == "active" {
		// Match scheduled active-ownership admission while releasing h.mu for
		// the durable peer-control scan. Work mutations remain serialized.
		h.mu.Unlock()
		pending, scanErr := h.unresolvedPeerControlLocked(owner.ID)
		h.mu.Lock()
		if current := h.workItems[item.ID]; current.Revision != item.Revision {
			http.Error(w, "work item changed; refresh before recovering", 409)
			return
		}
		if scanErr != nil || pending {
			http.Error(w, "cannot recover active Work while peer input is queued or uncertain", 409)
			return
		}
	}
	copy.WaitingOn = h.workWaitingOnLocked(&copy)
	if copy.Status == "active" && len(copy.WaitingOn) > 0 {
		copy.Status, copy.BlockedReason = "blocked", "Work dependencies must finish before execution can continue."
		copy.NextAction = "Wait for the existing prerequisites to finish."
	}
	copy.ArchiveState = nil
	copy.Revision++
	copy.UpdatedAt = time.Now().UTC()
	copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: req.ClientRef, At: copy.UpdatedAt, Actor: actor, Summary: "Recovered Work after restoring owner chat", Text: req.Reason, Status: copy.Status, ArchiveRestore: &req})
	if err := h.saveWorkLocked(&copy); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	// Notify views only: recovery never schedules or resumes a harness.
	h.mu.Unlock()
	h.appendEvent(sdkEvent{SessionID: copy.OwnerSessionID, Type: "work.updated", WorkID: copy.ID, Text: "Recovered Work after restoring owner chat"})
	h.mu.Lock()
	writeSDKJSON(w, 200, copy)
}
