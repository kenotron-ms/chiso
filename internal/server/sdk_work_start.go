package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"time"
)

type workStartChatIDKey struct{}
type workStartIdleChatKey struct{}

func (h *sdkChatHost) eligibleWorkChatLocked(chat *sdkChat, item *sdkWorkItem, projects []string, fresh bool) bool {
	if chat == nil || chat.Archived || chat.VoiceHandoff || chat.SideParentID != "" || chat.State != "ready" && !(fresh && chat.State == "starting") {
		return false
	}
	if h.nativeGoalScopeGap(*chat) != "" {
		return false
	}
	if chat.ID == h.workCreatorLocked(item).SessionID {
		return false
	}
	if len(projects) == 0 {
		if chat.WorkspaceID != "" {
			return false
		}
	} else if !slices.Contains(projects, chat.WorkspaceID) {
		return false
	}
	for _, other := range h.workItems {
		if other.ID != item.ID && other.OwnerSessionID == chat.ID && other.Status != "done" && other.Status != "cancelled" {
			return false
		}
		if other.ID != item.ID && other.Dispatch != nil && other.Dispatch.SessionID == chat.ID && other.Dispatch.State != "failed" && other.Status != "done" && other.Status != "cancelled" {
			return false
		}
	}
	return true
}

func assignWorkWorker(item *sdkWorkItem, dispatch *sdkWorkDispatch) {
	dispatch.AssignmentRevision = item.Revision + 1
	dispatch.WorkGoalRevision = item.GoalRevision
	if item.OwnerSessionID != dispatch.SessionID {
		if item.NativeGoal != nil && item.NativeGoal.ConditionHash == workGoalHash(item.GoalCondition) {
			item.NativeConditionHash = item.NativeGoal.ConditionHash
		}
		item.NativeGoal, item.GoalObservation = nil, nil
		item.Outcome, item.CompletionError = "", ""
	}
	item.OwnerSessionID = dispatch.SessionID
	item.Status = "active"
	owner := dispatch.SessionID
	item.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{
		ID: sdkID(), ClientRef: "dispatch-assigned:" + dispatch.ClientRef, At: dispatch.UpdatedAt,
		Actor: sdkWorkActor{Kind: "external-tool"}, Summary: "Scheduler assigned worker",
		LinkedSessionID: owner, OwnerSessionID: &owner, Status: "active",
	})
}

func (s *Server) finishWorkDispatch(id, ref, state, detail string) (sdkWorkItem, error) {
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.finishWorkDispatchLocked(id, ref, state, detail)
}

func (h *sdkChatHost) finishWorkDispatchLocked(id, ref, state, detail string) (sdkWorkItem, error) {
	item := h.workItems[id]
	if item == nil || item.Dispatch == nil || item.Dispatch.ClientRef != ref {
		return sdkWorkItem{}, errors.New("work dispatch reservation changed")
	}
	copy := *item
	// A delayed failure cannot supersede a confirmed receipt or a later decision.
	if (copy.Status == "open" || copy.Status == "active") &&
		(copy.Dispatch.State == "preparing" || copy.Dispatch.State == "starting") {
		dispatch := *copy.Dispatch
		if state == "failed" && dispatch.State == "starting" && dispatch.Detail != "" {
			detail += " Last attempt: " + dispatch.Detail
		}
		dispatch.State, dispatch.Detail = state, detail
		dispatch.UpdatedAt = time.Now().UTC()
		copy.Dispatch = &dispatch
		if state == "starting" {
			worker := h.chats[dispatch.SessionID]
			projects := h.workProjectIDsLocked(item)
			unreserved := *item
			unreserved.Dispatch = nil
			if item.Dispatch.State != "preparing" || copy.OwnerSessionID != "" {
				return sdkWorkItem{}, errors.New("work assignment changed before startup")
			}
			if !h.workEligibleLocked(&unreserved, false) || !h.eligibleWorkChatLocked(worker, item, projects, dispatch.ContextWorkID == "") {
				return h.finishWorkDispatchLocked(id, ref, "failed", "Work or its selected chat became ineligible before assignment.")
			}
			goal, err := h.goals.update(*worker, nil)
			if err != nil || goal.HumanPaused || dispatch.GoalMode == "native" && goal.RequestedRevision != 0 {
				return h.finishWorkDispatchLocked(id, ref, "failed", "The selected chat's goal changed or was paused before assignment.")
			}
			currentConfiguration := sdkWorkConfiguration{
				Harness: worker.Harness, Provider: worker.Provider, Bundle: worker.Bundle,
				Model: worker.Model, Effort: worker.Effort,
			}
			if dispatch.Configuration == nil || currentConfiguration != *dispatch.Configuration {
				return h.finishWorkDispatchLocked(id, ref, "failed", "The selected chat's configuration changed before assignment.")
			}
			assignWorkWorker(&copy, &dispatch)
		}
		if state == "failed" || state == "uncertain" {
			copy.Status = "blocked"
			if state == "failed" && copy.OwnerSessionID == dispatch.SessionID {
				copy.OwnerSessionID = ""
			}
			copy.BlockedReason = "The selected worker could not start."
			copy.NextAction = "Check the selected worker, then reopen Work and start it again."
			if state == "uncertain" {
				copy.BlockedReason = "Chiso could not confirm whether the selected worker started."
				copy.NextAction = "Open the selected chat and check whether it received the Work kickoff before resolving this dispatch."
				if dispatch.GoalMode == "native" {
					copy.NextAction = "Open the selected chat and inspect its native goal before resolving the dispatch."
				}
			}
			copy.NeedsHuman = true
			copy.Updates = append(slices.Clone(copy.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: "dispatch-outcome:" + ref,
				At: dispatch.UpdatedAt, Actor: sdkWorkActor{Kind: "external-tool"}, Summary: "Selected worker could not start",
				Text: detail, Status: "blocked", BlockedReason: &copy.BlockedReason, NextAction: &copy.NextAction})
		}
		if state != "sent" {
			copy.Revision++
		}
		copy.UpdatedAt = dispatch.UpdatedAt
		if err := h.saveWorkLocked(&copy); err != nil {
			return sdkWorkItem{}, err
		}
	}
	copy.CreatedBy = h.workCreatorLocked(&copy)
	copy.ProjectIDs = slices.Clone(h.workProjectIDsLocked(&copy))
	copy.WaitingOn = h.workWaitingOnLocked(&copy)
	return copy, nil
}

// Record a choice that cannot run so the scheduler never substitutes a worker
// or retries a failing runtime without an explicit Work update.
func (s *Server) recordWorkSelectionFailure(id, ref string, revision int, harness, source string, selectionErr error) {
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	item := h.workItems[id]
	if item == nil || item.Revision != revision || !h.workEligibleLocked(item, true) {
		return
	}
	now := time.Now().UTC()
	copy := *item
	copy.Status = "blocked"
	copy.BlockedReason = selectionErr.Error()
	copy.NextAction = "Fix the selected harness, set Work back to open, then retry dispatch with a new client_ref."
	copy.Dispatch = &sdkWorkDispatch{ClientRef: ref, State: "failed", Detail: selectionErr.Error(), ChoiceSource: source, Configuration: &sdkWorkConfiguration{Harness: harness}, CreatedAt: now, UpdatedAt: now}
	copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: "dispatch:" + ref, At: now, Actor: sdkWorkActor{Kind: "external-tool"}, Summary: "Selected worker unavailable", Text: "Choice source: " + source + ". Selected harness: " + harness + ". " + selectionErr.Error(), Status: "blocked", BlockedReason: &copy.BlockedReason, NextAction: &copy.NextAction})
	copy.Revision++
	copy.UpdatedAt = now
	if err := h.saveWorkLocked(&copy); err != nil {
		log.Printf("record Work selection failure %s: %v", id, err)
	}
}

func (s *Server) handleSDKWorkStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClientRef string `json:"clientRef"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&req) != nil || strings.TrimSpace(req.ClientRef) == "" || len(req.ClientRef) > 256 {
		http.Error(w, "clientRef required", 400)
		return
	}
	h := s.sdkChats
	id := r.PathValue("id")
	h.mu.Lock()
	item := h.workItems[id]
	if item == nil {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	if item.Dispatch != nil && (item.Dispatch.State != "failed" || item.Dispatch.ClientRef == req.ClientRef) {
		sameRef := item.Dispatch.ClientRef == req.ClientRef
		copy := *item
		copy.CreatedBy = h.workCreatorLocked(item)
		copy.ProjectIDs = slices.Clone(h.workProjectIDsLocked(item))
		copy.WaitingOn = h.workWaitingOnLocked(item)
		h.mu.Unlock()
		if !sameRef {
			http.Error(w, "work already dispatched", 409)
			return
		}
		writeSDKJSON(w, 200, copy)
		return
	}
	if !h.workEligibleLocked(item, true) {
		h.mu.Unlock()
		http.Error(w, "work is not eligible to start", 409)
		return
	}
	projects := slices.Clone(h.workProjectIDsLocked(item))
	projectPath := h.projects[projects[0]].Path
	selectedHarness := item.Harness
	choiceSource := "item"
	if selectedHarness == "" {
		selectedHarness = s.workDefaultHarness()
		choiceSource = "AI default"
	}
	selectedRevision := item.Revision
	h.mu.Unlock()
	config, err := s.selectWorkConfiguration(r.Context(), selectedHarness, projectPath)
	if err != nil {
		s.recordWorkSelectionFailure(id, req.ClientRef, selectedRevision, selectedHarness, choiceSource, err)
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	h.mu.Lock()
	item = h.workItems[id]
	if item == nil {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	if item.Dispatch != nil && (item.Dispatch.State != "failed" || item.Dispatch.ClientRef == req.ClientRef) {
		sameRef := item.Dispatch.ClientRef == req.ClientRef
		copy := *item
		copy.CreatedBy = h.workCreatorLocked(item)
		copy.ProjectIDs = slices.Clone(h.workProjectIDsLocked(item))
		copy.WaitingOn = h.workWaitingOnLocked(item)
		h.mu.Unlock()
		if !sameRef {
			http.Error(w, "work already dispatched", 409)
			return
		}
		writeSDKJSON(w, 200, copy)
		return
	}
	if !h.workEligibleLocked(item, true) {
		h.mu.Unlock()
		http.Error(w, "work is not eligible to start", 409)
		return
	}
	if item.Revision != selectedRevision || item.Harness == "" && s.workDefaultHarness() != selectedHarness {
		h.mu.Unlock()
		http.Error(w, "Work changed during worker selection; retry", http.StatusConflict)
		return
	}
	projects = slices.Clone(h.workProjectIDsLocked(item))
	workerID := sdkID()
	actor := h.requestWorkActorLocked(r)
	projectID := ""
	if len(projects) > 0 {
		projectID = projects[0]
	}
	now := time.Now().UTC()
	copy := *item
	reason := "Created a fresh worker chat for this Work item."
	configuration := config
	goalMode := "native"
	copy.Dispatch = &sdkWorkDispatch{ClientRef: req.ClientRef, SessionID: workerID, State: "preparing", SelectionReason: reason, Configuration: &configuration, ChoiceSource: choiceSource, GoalMode: goalMode, CreatedAt: now, UpdatedAt: now}
	setting := func(value string) string {
		if value == "" {
			return "none"
		}
		return value
	}
	selectionText := reason + " Choice source: " + choiceSource + ". Effective worker: " + config.Harness + "/" + config.Provider + ", bundle=" + setting(config.Bundle) + ", model=" + setting(config.Model) + ", effort=" + setting(config.Effort) + ". Goal control: " + goalMode + "."
	copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: "dispatch:" + req.ClientRef, At: now, Actor: actor, Summary: "Worker selected", Text: selectionText, LinkedSessionID: workerID})
	copy.Revision++
	copy.UpdatedAt = now
	if err := h.saveWorkLocked(&copy); err != nil {
		h.mu.Unlock()
		http.Error(w, err.Error(), 500)
		return
	}
	h.mu.Unlock()
	state, detail := "sent", ""
	payload, _ := json.Marshal(map[string]any{"WorkspaceID": projectID, "Harness": config.Harness, "Provider": config.Provider, "Bundle": config.Bundle, "Model": config.Model, "Effort": config.Effort, "Prompt": "Work: " + copy.Title, "WorkMode": "local"})
	ctx := context.WithValue(r.Context(), workStartChatIDKey{}, workerID)
	ctx = context.WithValue(ctx, workStartIdleChatKey{}, true)
	request := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/sdk-chats", bytes.NewReader(payload))
	response := httptest.NewRecorder()
	s.handleSDKChats(response, request)
	if response.Code != 201 {
		state, detail = "uncertain", strings.TrimSpace(response.Body.String())
		h.mu.Lock()
		if h.chats[workerID] == nil {
			state = "failed"
		}
		h.mu.Unlock()
	}
	if state == "sent" {
		if config.Harness == "opencode" {
			// Ordinary OpenCode chats may use older ACP builds. Require the
			// advertised steering and recovery capabilities only for Work,
			// after the selected runtime has initialized this exact chat.
			capCtx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
			raw, capErr := h.call(capCtx, "capabilities", map[string]any{"sessionId": workerID, "harness": config.Harness})
			cancel()
			var reported struct {
				Capabilities struct {
					NativeSteering bool `json:"native_steering"`
					NativeHistory  bool `json:"native_history"`
					NativeGoal     bool `json:"native_goal"`
				} `json:"capabilities"`
			}
			if capErr != nil || json.Unmarshal(raw, &reported) != nil {
				state, detail = "uncertain", "selected OpenCode ACP capability receipt was not confirmed; inspect the chat before retrying"
			} else if !reported.Capabilities.NativeSteering || !reported.Capabilities.NativeHistory || !reported.Capabilities.NativeGoal {
				state, detail = "failed", "selected OpenCode ACP does not advertise native goals, live steering and resumed history; update or qualify this runtime before retrying Work"
			}
		}
	}
	if state == "sent" {
		state = "starting"
	}
	if len(detail) > 4096 {
		detail = detail[:4096]
	}
	result, err := s.finishWorkDispatch(id, req.ClientRef, state, detail)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if result.Dispatch != nil && (result.Dispatch.State == "uncertain" || result.Dispatch.State == "failed") {
		h.notifyWorkKickoffFailure(result)
	}
	if result.Dispatch != nil && result.Dispatch.State == "starting" {
		s.wakeWork()
	}
	writeSDKJSON(w, 200, result)
}

func (h *sdkChatHost) notifyWorkKickoffFailure(item sdkWorkItem) {
	if item.Status != "blocked" || item.Dispatch == nil {
		return
	}
	if creatorID := h.localWorkCreatorID(&item); creatorID != "" && creatorID != item.Dispatch.SessionID {
		h.appendEvent(sdkEvent{SessionID: creatorID, Type: "work.attention", WorkID: item.ID, Text: "Work kickoff needs inspection: " + item.Title + ". Open the Work tab for details."})
	}
}

const workExecutionGuidance = "\n\nCarry every filed deliverable through verification and delivery. Check available tools and authorized alternatives before declaring a required check unavailable. When an operation takes longer than one tool response, keep its handle and inspect its actual outcome. If acknowledgement is lost, reconcile against durable evidence before retrying a mutation. For a recoverable failure, record what happened, try an authorized recovery, and continue independent work while waiting. If no authorized path can advance a required step, record the failed action, observed evidence, recovery attempted, and the precise next action or decision needed. Leave Work incomplete at a genuine authorization or credential gate."

const nativeWorkInstructions = "For the assigned Work goal, use the Chiso get_work_item tool with work_id=assigned and read the current record before executing. Confirm ownership, then update that item through update_work_item using its current expected_revision. Keep the exact filed condition. Once all required checks pass, record the concrete outcome and evidence together, finish the plan steps, and keep Work active unless review is expressly required. Chiso closes documented Work when the matched goal finishes. When a required action is genuinely blocked, record status=blocked with blocked_reason, observed evidence, and next_action in Work. Complete authorized preparation first and leave the goal incomplete." + workExecutionGuidance

func (s *Server) handleSDKWorkDispatchReset(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClientRef        string `json:"clientRef"`
		ExpectedRevision int    `json:"expectedRevision"`
		Reason           string `json:"reason"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&req) != nil || strings.TrimSpace(req.ClientRef) == "" || len(req.ClientRef) > 256 || req.ExpectedRevision < 1 || strings.TrimSpace(req.Reason) == "" || len(req.Reason) > 4096 {
		http.Error(w, "clientRef, expectedRevision, and reason required", 400)
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	h := s.sdkChats
	h.mu.Lock()
	item := h.workItems[r.PathValue("id")]
	if item == nil {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	actor := h.requestWorkActorLocked(r)
	if actor.Kind == "chat" && actor.SessionID != h.workCreatorLocked(item).SessionID && actor.SessionID != item.OwnerSessionID && (item.Dispatch == nil || actor.SessionID != item.Dispatch.SessionID) {
		h.mu.Unlock()
		http.Error(w, "only the creator, owner, or selected chat can resolve this dispatch", 403)
		return
	}
	resetRef := "dispatch-reset:" + req.ClientRef
	message := "Resolved uncertain kickoff as failed: " + req.Reason
	for _, update := range item.Updates {
		if update.ClientRef != resetRef {
			continue
		}
		if update.Text != message {
			h.mu.Unlock()
			http.Error(w, "clientRef already used with different reason", 409)
			return
		}
		copy := *item
		copy.CreatedBy = h.workCreatorLocked(item)
		copy.ProjectIDs = slices.Clone(h.workProjectIDsLocked(item))
		copy.WaitingOn = h.workWaitingOnLocked(item)
		h.mu.Unlock()
		writeSDKJSON(w, 200, copy)
		return
	}
	if item.Revision != req.ExpectedRevision {
		h.mu.Unlock()
		http.Error(w, "work item changed; inspect before resolving dispatch", 409)
		return
	}
	if item.Status != "open" || item.OwnerSessionID != "" || item.Dispatch == nil || item.Dispatch.State != "uncertain" {
		h.mu.Unlock()
		http.Error(w, "only an unclaimed uncertain kickoff can be reset", 409)
		return
	}
	if chat := h.chats[item.Dispatch.SessionID]; chat != nil && (chat.State == "starting" || chat.State == "working") {
		h.mu.Unlock()
		http.Error(w, "selected chat is still running; inspect it before resolving dispatch", 409)
		return
	}
	now := time.Now().UTC()
	copy := *item
	dispatch := *item.Dispatch
	dispatch.State = "failed"
	dispatch.Detail = req.Reason
	dispatch.UpdatedAt = now
	copy.Dispatch = &dispatch
	copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: resetRef, At: now, Actor: actor, Text: message, LinkedSessionID: dispatch.SessionID, ExpectedRevision: &req.ExpectedRevision})
	copy.Revision++
	copy.UpdatedAt = now
	if err := h.saveWorkLocked(&copy); err != nil {
		h.mu.Unlock()
		http.Error(w, err.Error(), 500)
		return
	}
	copy.CreatedBy = h.workCreatorLocked(&copy)
	copy.ProjectIDs = slices.Clone(h.workProjectIDsLocked(&copy))
	copy.WaitingOn = h.workWaitingOnLocked(&copy)
	h.mu.Unlock()
	writeSDKJSON(w, 200, copy)
}
