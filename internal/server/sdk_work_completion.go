package server

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"slices"
	"time"
)

type sdkWorkCompletion struct {
	ClosedWithoutReview    bool                `json:"closedWithoutReview,omitempty"`
	Reason                 string              `json:"reason"`
	Resolutions            []sdkWorkResolution `json:"resolutions,omitempty"`
	ReviewedUnreadComments bool                `json:"reviewedUnreadComments,omitempty"`
}

type sdkWorkResolution struct {
	sdkWorkStepChange
	Reason string `json:"reason"`
}

func (s *Server) handleSDKWorkComplete(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Muxterm-Origin") != "" || (!humanBrowserRequest(r) && !s.remoteChatBridgeRequest(r)) {
		http.Error(w, "Mark complete requires an authorized human in the Work pane", http.StatusForbidden)
		return
	}
	var req struct {
		ClientRef        string `json:"clientRef"`
		ExpectedRevision *int   `json:"expectedRevision"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 128<<10)).Decode(&req) != nil || req.ExpectedRevision == nil {
		http.Error(w, "current Work revision required", http.StatusBadRequest)
		return
	}
	s.applySDKWorkUpdate(w, r, sdkWorkUpdateRequest{
		ClientRef: req.ClientRef, ExpectedRevision: req.ExpectedRevision,
		Status: "done", Summary: "Marked complete by a human",
		Text: "Human marked this Work complete. Unfinished plan steps were skipped; no additional verification is claimed.",
	}, &sdkWorkCompletion{ClosedWithoutReview: true})
}

func validateWorkCompletion(item *sdkWorkItem, _ *sdkWorkCompletion) error {
	if item.Status == "done" || item.Status == "cancelled" {
		return errors.New("Work is already closed")
	}
	return nil
}

// Human closure records a decision, not a claim that unfinished checks passed.
// Keep resolved steps and previously reported outcomes/evidence intact.
func reconcileHumanCompletedPlan(item *sdkWorkItem) {
	item.Plan = slices.Clone(item.Plan)
	if item.Dispatch != nil {
		dispatch := *item.Dispatch
		dispatch.State = "completed"
		dispatch.Detail = "Work completed by a human."
		if dispatch.ContinuationState == "preparing" {
			dispatch.ContinuationState = "cancelled"
		}
		dispatch.UpdatedAt = time.Now().UTC()
		item.Dispatch = &dispatch
	}
	for i := range item.Plan {
		if item.Plan[i].Status != "done" && item.Plan[i].Status != "skipped" {
			item.Plan[i].Status = "skipped"
		}
	}
}

// The durable human event is also the worker-update fence after a restart.
func humanCompletedWork(item *sdkWorkItem) bool {
	if item.Status != "done" {
		return false
	}
	for _, update := range item.Updates {
		if update.Completion != nil && update.Status == "done" {
			return true
		}
	}
	return false
}

// Retry ledger projection after a crash between the Work and goal writes.
// A persisted dispatch receipt is observed, never replayed on uncertainty.
// Caller holds h.mu and the normal Work admission path fences active sends.
func (h *sdkChatHost) syncHumanCompletedWorkGoalLocked(item *sdkWorkItem) {
	if !humanCompletedWork(item) || item.OwnerSessionID == "" {
		return
	}
	chat := h.chats[item.OwnerSessionID]
	if chat == nil || chat.Archived {
		return
	}
	document, err := h.goals.update(*chat, nil)
	if err != nil || !workGoalMatches(item, chat.ID, document) {
		return
	}
	ref := "human-work-complete:" + item.ID
	if slices.ContainsFunc(document.Receipts, func(receipt goalReceipt) bool { return receipt.ID == ref }) {
		return
	}
	document, err = h.goals.update(*chat, func(goal *goalDocument) error {
		if !workGoalMatches(item, chat.ID, *goal) {
			return errGoalConflict
		}
		goal.HumanPaused = true
		goal.ExecutionAuthorizedRevision = 0
		goal.AgentPauseRevision = 0
		goal.ControlVersion++
		goal.State = "paused"
		goal.Receipts = append(goal.Receipts, goalReceipt{
			ID: ref, Action: "pause", Actor: "human", Status: "dispatching",
			Revision: goal.RequestedRevision, ControlVersion: goal.ControlVersion,
			Detail: "Human completed associated Work; stop further execution without claiming native goal achievement.", At: time.Now().UTC(),
		})
		return nil
	})
	if err != nil {
		log.Printf("stop human-completed Work goal %s: %v", item.ID, err)
		return
	}
	go h.dispatchGoal(*chat, ref, "pause", item.GoalCondition, true, document.RequestedRevision, document.ControlVersion, "")
}
