package server

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"
)

type sdkWorkGoalReplacement struct {
	ClientRef      string `json:"clientRef"`
	Condition      string `json:"condition"`
	OwnerSessionID string `json:"ownerSessionId"`
	WorkRevision   int    `json:"workRevision"`
	DispatchRef    string `json:"dispatchRef"`
	ControlVersion int    `json:"controlVersion"`
}

// A human revision retains the assignment and any existing pause. Work stores
// the request before native dispatch; only an observed runner revision is applied.
func (s *Server) handleSDKWorkGoalReplace(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "replacing a Work goal requires human approval", http.StatusForbidden)
		return
	}
	var req struct {
		ClientRef      string `json:"clientRef"`
		Condition      string `json:"condition"`
		WorkRevision   int    `json:"workRevision"`
		ControlVersion int    `json:"controlVersion"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req) != nil ||
		strings.TrimSpace(req.ClientRef) == "" || len(req.ClientRef) > 160 || req.WorkRevision < 1 {
		http.Error(w, "clientRef and Work revision are required", http.StatusBadRequest)
		return
	}
	condition := strings.TrimSpace(req.Condition)
	if condition == "" {
		http.Error(w, "Goal condition required", http.StatusBadRequest)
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
	receiptID := "work-replace:" + item.ID + ":" + req.ClientRef
	for _, update := range item.Updates {
		if update.ClientRef != receiptID {
			continue
		}
		if update.GoalCondition == nil || *update.GoalCondition != condition || update.ExpectedRevision == nil || *update.ExpectedRevision != req.WorkRevision {
			http.Error(w, "clientRef already used for another replacement", http.StatusConflict)
			return
		}
		writeSDKJSON(w, http.StatusAccepted, item)
		return
	}
	chatID := workGoalRequestedChatID(item)
	if chatID == "" ||
		(item.Status != "active" && item.Status != "blocked" && !(item.Status == "open" && item.OwnerSessionID == "")) || item.GoalCondition == condition {
		http.Error(w, "Work changed or has no replaceable dispatched goal", http.StatusConflict)
		return
	}
	chat := h.chats[chatID]
	if chat == nil || chat.Archived {
		http.Error(w, "Owning chat unavailable", http.StatusConflict)
		return
	}
	check := checkWorkGoal(condition, item.GoalRevision+1)
	if !check.Passed {
		writeSDKJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": "revise the replacement condition", "goalCheck": check})
		return
	}
	goal, err := h.goals.update(*chat, nil)
	if err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	replacement := sdkWorkGoalReplacement{ClientRef: req.ClientRef, Condition: condition, OwnerSessionID: chat.ID,
		DispatchRef: item.Dispatch.ClientRef, WorkRevision: req.WorkRevision, ControlVersion: req.ControlVersion}
	intent := item.GoalReplacement
	retrying := intent != nil && *intent == replacement
	if (!retrying && item.Revision != req.WorkRevision) || (intent != nil && !retrying) {
		http.Error(w, "Work changed or a replacement is awaiting reconciliation", http.StatusConflict)
		return
	}
	reserved := retrying && goal.ControlVersion == req.ControlVersion+1 &&
		slices.ContainsFunc(goal.Receipts, func(receipt goalReceipt) bool {
			return receipt.ID == receiptID && receipt.Revision == goal.RequestedRevision && receipt.Objective == condition
		})
	if !reserved && !workGoalRequestMatches(item, chat.ID, goal) {
		http.Error(w, "Goal needs reconciliation", http.StatusConflict)
		return
	}
	if !reserved && goal.ControlVersion != req.ControlVersion {
		http.Error(w, "Goal changed; reopen the editor", http.StatusConflict)
		return
	}
	if item.GoalReplacement == nil {
		copy := *item
		copy.GoalReplacement = &replacement
		copy.Revision++
		copy.UpdatedAt = time.Now().UTC()
		if err := h.saveWorkLocked(&copy); err != nil {
			http.Error(w, err.Error(), http.StatusServiceUnavailable)
			return
		}
		item = &copy
	}

	provenance := "human-work-replacement:" + item.ID
	// A hosted submission keeps its frozen scope. Managed adapters have no
	// runner objective amendment API: recording local text is not application.
	unsupported := ""
	if resolveWork(item) && item.ResolveRun != nil {
		unsupported = "Sandbox goal update unavailable"
	} else if goal.Mode == "muxterm-work" {
		unsupported = "Runner goal update unavailable"
	} else if slices.Contains([]string{"claude", "copilot", "antigravity"}, chat.Harness) &&
		(goal.HumanPaused || goal.State == "paused" || goal.AgentPauseRevision != 0) {
		// These adapters suspend by clear/off/cancel; they cannot install a
		// different paused objective without starting it.
		unsupported = "Paused goal update unavailable for " + chat.Harness
	}
	status := "dispatching"
	if unsupported != "" {
		status = "unsupported"
	}
	document, err := h.goals.update(*chat, func(document *goalDocument) error {
		if reserved && document.ControlVersion == goal.ControlVersion {
			for index := range document.Receipts {
				if document.Receipts[index].ID == receiptID {
					// Reconcile the reserved request without replaying a native call.
					if document.Receipts[index].Status == "dispatching" {
						document.Receipts[index].Status = "uncertain"
						document.Receipts[index].Detail = "Work save recovered; inspect the native objective before any further control."
					}
					return nil
				}
			}
		}
		if document.ControlVersion != req.ControlVersion {
			return errGoalConflict
		}
		document.RequestedRevision++
		document.ControlVersion++
		document.ExecutionAuthorizedRevision = document.RequestedRevision
		if document.HumanPaused || document.State == "paused" || document.AgentPauseRevision != 0 {
			document.ExecutionAuthorizedRevision = 0
		}
		if document.AgentPauseRevision != 0 {
			document.AgentPauseRevision = document.RequestedRevision
		}
		document.LinkedWorkIDs = append(slices.Clone(document.LinkedWorkIDs), item.ID)
		now := time.Now().UTC()
		document.Revisions = append(document.Revisions, goalRevision{Revision: document.RequestedRevision, Condition: condition, Provenance: provenance, At: now})
		document.Receipts = append(document.Receipts, goalReceipt{ID: receiptID, Action: "set", Objective: condition, Revision: document.RequestedRevision, Actor: provenance, ControlVersion: document.ControlVersion, Status: status, Detail: unsupported, At: now, WorkID: item.ID, WorkAssignmentRevision: item.Dispatch.AssignmentRevision, WorkGoalRevision: item.GoalRevision + 1})
		return nil
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	copy := *item
	now := time.Now().UTC()
	copy.GoalCondition = condition
	if copy.Brief == item.GoalCondition {
		copy.Brief = condition
	}
	if copy.Acceptance == item.GoalCondition {
		copy.Acceptance = condition
	}
	copy.GoalRevision++
	copy.GoalFiledRevision = copy.GoalRevision
	copy.GoalApproved = copy.GoalRevision
	copy.GoalApprovedAt = &now
	copy.GoalCheck = &check
	copy.GoalObservation = nil
	copy.CompletionError = ""
	if copy.Dispatch != nil {
		dispatch := *copy.Dispatch
		dispatch.WorkGoalRevision = copy.GoalRevision
		copy.Dispatch = &dispatch
	}
	copy.GoalReplacement = nil
	copy.Revision++
	copy.UpdatedAt = now
	detail := "Requested revision saved; runner acknowledgement is recorded separately. Previous condition: " + item.GoalCondition
	if unsupported != "" {
		detail += "\n\n" + unsupported + ". The existing execution retains its original objective and identity. Inspect its supported goal controls and reconcile this requested revision before completion; no replacement execution was submitted."
	}
	copy.Updates = append(slices.Clone(copy.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: receiptID, At: now,
		Actor: sdkWorkActor{Kind: "human"}, Summary: "Updated the goal", Text: detail,
		GoalCondition: &condition, GoalRevision: copy.GoalRevision, GoalApproved: true, ExpectedRevision: &req.WorkRevision})
	if err := h.saveWorkLocked(&copy); err != nil {
		http.Error(w, "replacement is awaiting reconciliation: "+err.Error(), http.StatusServiceUnavailable)
		return
	}
	if status == "dispatching" && !reserved {
		paused := document.HumanPaused || document.State == "paused" || document.AgentPauseRevision != 0
		go h.dispatchGoal(*chat, receiptID, "set", condition, paused, document.RequestedRevision, document.ControlVersion, "")
	}
	writeSDKJSON(w, http.StatusAccepted, &copy)
}

// A command receipt is separate from the runner binding. Keep provider refusals
// and unknown acknowledgements in Work without replacing a later human edit.
func (h *sdkChatHost) recordWorkGoalReplacementReceipt(chat sdkChat, document goalDocument, receiptID string) {
	if !strings.HasPrefix(receiptID, "work-replace:") {
		return
	}
	for _, receipt := range document.Receipts {
		if receipt.ID != receiptID || receipt.WorkID == "" {
			continue
		}
		h.mu.Lock()
		defer h.mu.Unlock()
		item := h.workItems[receipt.WorkID]
		if item == nil || item.OwnerSessionID != chat.ID || item.Dispatch == nil || item.Dispatch.SessionID != chat.ID || item.GoalRevision != receipt.WorkGoalRevision {
			return
		}
		ref := "work-goal-control-result:" + receipt.ID
		if slices.ContainsFunc(item.Updates, func(update sdkWorkUpdate) bool { return update.ClientRef == ref }) {
			return
		}
		detail := fmt.Sprintf("%s native set receipt %s: %s. Requested Work revision %d; native goal revision %d. Runner application is recorded separately by its observed binding.", chat.Harness, receipt.ID, receipt.Status, receipt.WorkGoalRevision, receipt.Revision)
		if receipt.Status == "unsupported" {
			if strings.HasPrefix(receipt.Detail, "goal objective must be at most ") && strings.HasSuffix(receipt.Detail, " characters") && len(receipt.Detail) < 100 {
				detail += " Native rejection: " + receipt.Detail + "."
			}
			detail += " Keep the requested text intact; use a native runtime supporting this condition, or have a human revise it. Do not report it applied."
		} else if receipt.Status == "uncertain" || receipt.Status == "failed" {
			detail += " Inspect the retained receipt and current native objective without replaying this control. Reconcile the requested revision before completion."
		}
		copy := *item
		copy.Revision++
		copy.UpdatedAt = time.Now().UTC()
		copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: ref, At: copy.UpdatedAt,
			Actor: sdkWorkActor{Kind: "external-tool"}, Summary: "Recorded native goal update acknowledgement", Text: detail})
		if err := h.saveWorkLocked(&copy); err != nil {
			log.Printf("record native Work goal update %s: %v", item.ID, err)
		}
		return
	}
}
