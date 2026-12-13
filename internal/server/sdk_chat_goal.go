package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type goalControlContextKey struct{}

type goalRequestError struct {
	status  int
	message string
}

func (err *goalRequestError) Error() string {
	return err.message
}

func humanBrowserRequest(r *http.Request) bool {
	if r.Header.Get("X-Chiso-Agent") != "" || r.Header.Get("Authorization") != "" {
		return false
	}
	if (r.URL.Path == "/ws" || (strings.HasPrefix(r.URL.Path, "/api/ai/library/") && strings.HasSuffix(r.URL.Path, "/terminal"))) && r.Header.Get("Sec-WebSocket-Key") != "" {
		origin, err := url.Parse(r.Header.Get("Origin"))
		return err == nil && origin.Host == r.Host && (origin.Scheme == "http" || origin.Scheme == "https")
	}
	return r.Header.Get("Sec-Fetch-Site") == "same-origin"
}

func (s *Server) goalHumanActor(r *http.Request) string {
	actor := "human-browser:local-auth-bypass"
	if s.noAuth {
		actor = "human-browser:development-no-auth"
	}
	if cookie, err := r.Cookie(SessionCookieName); err == nil && s.authSrv != nil {
		if info, err := s.authSrv.Manager().LoadAccessToken(r.Context(), cookie.Value); err == nil {
			actor = "human:" + info.GetUserID()
		}
	}
	return actor
}

func (s *Server) handleGoalLedger(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) {
		http.Error(w, "shared ledger requires a human browser; use scoped goal reads", 403)
		return
	}
	documents, err := s.sdkChats.goals.documents()
	if err != nil {
		http.Error(w, err.Error(), 503)
		return
	}
	writeSDKJSON(w, 200, documents)
}

// A retained native pointer is not authority to move its history or start a
// shared native goal database. Check the existing isolation marker before any
// attachment, condition mutation or release of a human pause.
func (h *sdkChatHost) nativeGoalScopeGap(chat sdkChat) string {
	if chat.NativeID == "" {
		return ""
	}
	scope, err := h.accountScope()
	if err != nil {
		return "Native account scope could not be verified."
	}
	scopeHash := fmt.Sprintf("%x", sha256.Sum256([]byte(scope)))
	chatHash := fmt.Sprintf("%x", sha256.Sum256([]byte(chat.ID)))
	marker := ""
	switch chat.Harness {
	case "opencode":
		marker = filepath.Join(h.dir, "opencode-state", scopeHash, chatHash, ".chiso-native-goals-v1")
	case "deepseek":
		marker = filepath.Join(h.dir, "deepseek-state", scope, chat.ID, ".chiso-native-goals-v1")
	case "amplifier":
		marker = filepath.Join(h.dir, "amplifier-native-goals", scopeHash, chatHash+".marker")
	default:
		return ""
	}
	if info, err := os.Lstat(marker); err != nil || !info.Mode().IsRegular() {
		return "This retained " + chat.Harness + " chat keeps its original native state. Native goals require a qualified scoped chat; its history, filed condition and pause were not migrated or replayed. Ordinary chat remains available."
	}
	return ""
}

func (s *Server) handleSDKGoal(w http.ResponseWriter, r *http.Request) {
	h := s.sdkChats
	id := r.PathValue("id")
	workID := r.URL.Query().Get("workId")
	h.mu.Lock()
	current := h.chats[id]
	if current == nil {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	chat := *current
	h.mu.Unlock()
	if r.Method == http.MethodGet {
		scopeGap := h.nativeGoalScopeGap(chat)
		if supportsNativeGoalControl(chat.Harness) && scopeGap == "" {
			ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
			if err := h.refreshNativeGoal(ctx, chat); err != nil {
				h.appendEvent(sdkEvent{SessionID: id, Type: "goal.capability", Message: "Native goal snapshot unavailable: " + err.Error()})
			}
			cancel()
		}
		h.mu.Lock()
		document, err := h.goals.update(chat, nil)
		matched := workID == "" || (err == nil && h.workGoalReadMatchesLocked(workID, id, document))
		workControlSupported := workID == "" || (err == nil && h.workGoalControlMatchesLocked(workID, id, document))
		h.mu.Unlock()
		if err == nil && !matched {
			http.Error(w, "Work has no matching current goal in this chat", http.StatusConflict)
			return
		}
		if err != nil {
			http.Error(w, err.Error(), 503)
			return
		}
		if scopeGap != "" {
			document.Gap = scopeGap
		}
		if document.Mode == "muxterm-work" || !workControlSupported {
			document.Gap = "Retained application-owned goal; execution is unsupported. The condition, history and human pause are preserved. Explicitly authorize a native assignment."
		}
		if document.Gap == "" {
			document.Gap = goalCapabilityGap(chat.Harness)
		}
		writeSDKJSON(w, 200, struct {
			goalDocument
			Supported           bool `json:"supported"`
			PausedEditSupported bool `json:"pausedEditSupported"`
		}{document, supportsNativeGoalControl(chat.Harness) && scopeGap == "" && document.Mode != "muxterm-work" && workControlSupported, nativePausedGoalInstallGap(chat.Harness) == ""})
		return
	}
	var req struct {
		Action          string   `json:"action"`
		Objective       string   `json:"objective"`
		ClientRef       string   `json:"clientRef"`
		ExpectedVersion *int     `json:"expectedVersion"`
		WorkRevision    *int     `json:"workRevision"`
		Evidence        []string `json:"evidence"`
		ProposalID      string   `json:"proposalId"`
		StartBy         string   `json:"startBy"`
		SourceChatID    string   `json:"sourceChatId"`
		InputID         string   `json:"inputId"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 32<<10)).Decode(&req) != nil || req.ClientRef == "" || len(req.ClientRef) > 200 || req.ExpectedVersion == nil {
		http.Error(w, "action, clientRef and expectedVersion are required", 400)
		return
	}
	human := humanBrowserRequest(r)
	var intent *goalResumeIntent
	if req.SourceChatID != "" || req.InputID != "" {
		h.mu.Lock()
		origin, valid := h.controlOriginLocked(r.Header.Get("X-Chiso-Origin"), id)
		h.mu.Unlock()
		voiceIntent, fromVoice := r.Context().Value(goalResumeVoiceContextKey{}).(goalResumeIntent)
		voiceSource := fromVoice && voiceIntent.Source == "voice" && voiceIntent.SourceChatID == req.SourceChatID && voiceIntent.InputID == req.InputID
		if ((!valid || origin.Type != "chat-message" || origin.ChatID != req.SourceChatID) && !voiceSource) || req.Action != "resume" {
			http.Error(w, "conversational resume requires the source chat capability and a resume action", http.StatusForbidden)
			return
		}
		recorded, err := h.readGoalResumeIntent(req.SourceChatID, req.InputID)
		if err != nil || recorded.ChatID != id || recorded.Clarification != "" || recorded.ControlVersion != *req.ExpectedVersion ||
			(recorded.WorkID != "" && (req.WorkRevision == nil || *req.WorkRevision != recorded.WorkRevision)) {
			http.Error(w, "No matching unambiguous human resume intent; read the source intent and ask for clarification", http.StatusForbidden)
			return
		}
		intent, human, workID = &recorded, true, recorded.WorkID
	}
	actor := "human-browser"
	if human {
		actor = s.goalHumanActor(r)
		if intent != nil {
			actor = intent.Actor
		}
	}
	if !human {
		h.mu.Lock()
		origin, valid := h.controlOriginLocked(r.Header.Get("X-Chiso-Origin"), id)
		h.mu.Unlock()
		if !valid || origin.Type != "chat-message" || origin.ChatID != id {
			http.Error(w, "goal control requires a human browser or owner chat capability", 403)
			return
		}
		actor = origin.ChatID
		if req.Action == "evidence" && origin.ChatID != id {
			http.Error(w, "agents can report evidence only for their own goal", 403)
			return
		}
		if req.Action == "set" || req.Action == "approve" {
			http.Error(w, "only a human may set or revise the stop condition", 403)
			return
		}
	}
	objective := strings.TrimSpace(req.Objective)
	if req.Action == "set" && (objective == "" || len([]rune(objective)) > 4000) {
		http.Error(w, "goal must contain 1 to 4000 characters", 400)
		return
	}
	if req.Action != "set" && req.Action != "pause" && req.Action != "resume" && req.Action != "clear" && req.Action != "evidence" && req.Action != "propose" && req.Action != "approve" && req.Action != "start" {
		http.Error(w, "unknown goal action", 400)
		return
	}
	currentGoal, err := h.goals.update(chat, nil)
	if err != nil {
		http.Error(w, "goal ledger unavailable: "+err.Error(), http.StatusServiceUnavailable)
		return
	}
	if slices.Contains([]string{"set", "approve", "start", "pause", "resume", "clear"}, req.Action) {
		if gap := h.nativeGoalScopeGap(chat); gap != "" {
			http.Error(w, gap, http.StatusUnprocessableEntity)
			return
		}
	}
	workOwned := currentGoal.Mode == "muxterm-work"
	if workOwned || human || (req.Action != "evidence" && req.Action != "propose") {
		// Work sends hold the read side through admission. A human pause
		// waits for in-flight admission, then closes the gate before another
		// Work continuation can enter the adapter.
		h.workSendMu.Lock()
		defer h.workSendMu.Unlock()
		h.mu.Lock()
		changed := current.Harness != chat.Harness
		h.mu.Unlock()
		if changed {
			http.Error(w, "The chat harness changed. Refresh before controlling its goal.", http.StatusConflict)
			return
		}
	}
	if (workOwned || !supportsNativeGoalControl(chat.Harness)) && slices.Contains([]string{"set", "approve", "start", "pause", "resume", "clear"}, req.Action) {
		http.Error(w, "Native goal control unavailable: "+goalCapabilityGap(chat.Harness)+" Retained application-owned goals require an explicit native assignment.", http.StatusUnprocessableEntity)
		return
	}
	if req.StartBy != "" && req.StartBy != "human" {
		http.Error(w, "startBy must be human", 400)
		return
	}
	if req.Action == "propose" && (objective == "" || len([]rune(objective)) > 4000) {
		http.Error(w, "a proposal requires a condition of 1 to 4000 characters", 400)
		return
	}
	if workID != "" && (!human || (req.Action != "pause" && req.Action != "resume")) {
		http.Error(w, "Work goal control requires a human pause or resume", http.StatusForbidden)
		return
	}
	var admitted, recorded bool
	nativeAction := req.Action
	if len(req.Evidence) > 32 || len(objective) > 16000 {
		http.Error(w, "report is too large", 400)
		return
	}
	for _, reference := range req.Evidence {
		if len(reference) > 2000 {
			http.Error(w, "evidence reference is too large", 400)
			return
		}
	}
	h.mu.Lock()
	if current.Archived {
		h.mu.Unlock()
		http.Error(w, "Chat is archived", http.StatusConflict)
		return
	}
	document, err := h.goals.updateGoal(chat, func(document *goalDocument) error {
		for _, receipt := range document.Receipts {
			if receipt.ID == req.ClientRef || (intent != nil && receipt.HumanIntent != nil && receipt.HumanIntent.SourceChatID == intent.SourceChatID && receipt.HumanIntent.InputID == intent.InputID) {
				sameIntent := intent == nil && receipt.HumanIntent == nil || intent != nil && receipt.HumanIntent != nil && intent.SourceChatID == receipt.HumanIntent.SourceChatID && intent.InputID == receipt.HumanIntent.InputID
				if !sameIntent || receipt.Actor != actor || receipt.Action != req.Action || (req.Action != "approve" && receipt.Objective != objective) || receipt.ProposalID != req.ProposalID || receipt.StartBy != req.StartBy || !slices.Equal(receipt.Evidence, req.Evidence) {
					return &goalRequestError{http.StatusBadRequest, "clientRef already used for another request"}
				}
				return nil
			}
		}

		if workID != "" {
			if !h.workGoalControlMatchesLocked(workID, id, *document) {
				return &goalRequestError{http.StatusConflict, "Work has no matching current goal in this chat"}
			}
			if req.WorkRevision == nil || h.workItems[workID].Revision != *req.WorkRevision {
				return &goalRequestError{http.StatusConflict, "Work changed; refresh before controlling its goal"}
			}
		}
		if document.ControlVersion != *req.ExpectedVersion {
			return errGoalConflict
		}
		proposalIndex := -1
		if req.Action == "approve" {
			for index, proposal := range document.Receipts {
				if proposal.ID == req.ProposalID && proposal.Action == "propose" && proposal.Status == "recorded" {
					objective, proposalIndex = proposal.Objective, index
					break
				}
			}
			if proposalIndex < 0 {
				return &goalRequestError{http.StatusNotFound, "pending proposal not found"}
			}
		}
		if chat.Harness == "amplifier-unified" && (req.Action == "set" || req.Action == "approve") &&
			document.RequestedRevision > 0 && objective != currentGoalCondition(*document) &&
			!document.HumanPaused && document.State != "paused" && document.State != "cleared" && !workGoalAchievedState(document.State) {
			return &goalRequestError{http.StatusUnprocessableEntity, "Pause the current native Unified task before editing its objective."}
		}
		if chat.Harness == "amplifier-unified" && req.Action == "approve" && req.StartBy == "human" &&
			document.RequestedRevision > 0 && objective != currentGoalCondition(*document) &&
			(document.HumanPaused || document.AgentPauseRevision != 0 || document.State == "paused") {
			return &goalRequestError{http.StatusUnprocessableEntity, "Approve the replacement while paused, then Resume the saved native task explicitly."}
		}
		if req.Action == "approve" && req.StartBy != "human" && nativePausedGoalInstallGap(chat.Harness) != "" {
			return &goalRequestError{http.StatusUnprocessableEntity, "This native runtime cannot approve a goal without starting it. Choose Start now to approve and start the native goal."}
		}
		if (req.Action == "resume" || req.Action == "start") && workGoalAchievedState(document.State) {
			if gap := nativeCompletedGoalResumeGap(chat.Harness); gap != "" {
				return &goalRequestError{http.StatusUnprocessableEntity, gap}
			}
		}
		// Check the current hold under the mutation fence, after idempotent
		// receipt lookup. A pause cannot race a replacement into the ledger.
		if (req.Action == "set" || req.Action == "approve") && (document.HumanPaused || document.AgentPauseRevision != 0 || document.State == "paused") {
			if gap := nativePausedGoalInstallGap(chat.Harness); gap != "" {
				return &goalRequestError{http.StatusUnprocessableEntity, gap}
			}

		}
		if intent != nil {
			if time.Since(intent.At) > 30*time.Minute || document.RequestedRevision != intent.GoalRevision || document.HumanPaused != intent.HumanPaused || document.AppliedRevision != intent.GoalRevision ||
				document.Revisions[len(document.Revisions)-1].Condition != intent.Condition {
				return &goalRequestError{http.StatusConflict, "The goal or pause changed since the human instruction. Ask for a new instruction."}
			}
			if intent.WorkID != "" {
				item := h.workItems[intent.WorkID]
				if item == nil || !workGoalMatches(item, id, *document) || item.Revision != intent.WorkRevision || item.GoalRevision != intent.WorkGoalRevision ||
					item.OwnerSessionID != intent.OwnerSessionID || item.BlockedReason != intent.BlockedReason || item.HeldByHuman != intent.HeldByHuman || len(h.workWaitingOnLocked(item)) != 0 || item.GoalReplacement != nil {
					return &goalRequestError{http.StatusConflict, "Work ownership, blockers, hold or filed goal changed. Ask for a new instruction."}
				}
			}
		}
		if req.Action == "resume" && document.HumanPaused && document.AppliedRevision != document.RequestedRevision {
			return &goalRequestError{http.StatusConflict, "confirm the requested goal is applied before releasing the human pause"}
		}
		if document.HumanPaused && !human && (req.Action == "resume" || req.Action == "start") {
			return &goalRequestError{http.StatusForbidden, "only a human can release a human pause"}
		}
		if (req.Action == "pause" || req.Action == "resume" || req.Action == "clear" || req.Action == "start") && document.RequestedRevision == 0 {
			return &goalRequestError{http.StatusBadRequest, "no native goal is set"}
		}
		for _, receipt := range document.Receipts {
			if receipt.Status == "dispatching" {
				return &goalRequestError{http.StatusLocked, "native control acknowledgement is still pending; inspect ledger"}
			}
		}
		if req.Action == "approve" {
			document.Receipts[proposalIndex].Status = "approved"
		}
		if req.Action == "set" || req.Action == "approve" {
			h.linkGoalWorkLocked(id, document, *document)
			document.PendingWorkIDs = slices.Clone(document.LinkedWorkIDs)
			document.RequestedRevision++
			document.Revisions = append(document.Revisions, goalRevision{Revision: document.RequestedRevision, Condition: objective, Provenance: actor, At: time.Now().UTC()})
			document.AgentPauseRevision = 0
		}
		if req.Action == "start" || req.Action == "resume" {
			if !human && req.Action == "resume" {
				if err := h.checkAgentWorkResumeLocked(id, *document); err != nil {
					return &goalRequestError{http.StatusForbidden, err.Error()}
				}
			}
			if !human && (req.Action == "start" || document.AgentPauseRevision != document.RequestedRevision || document.ExecutionAuthorizedRevision != document.RequestedRevision) {
				return &goalRequestError{http.StatusForbidden, "only a human may start or resume this goal"}
			}
			if intent == nil || len(intent.RemainingSteps) == 0 {
				document.ExecutionAuthorizedRevision = document.RequestedRevision
				document.AgentPauseRevision = 0
			}
			nativeAction = "resume"
		}
		if human && req.Action == "pause" {
			document.HumanPaused = true
		}
		if !human && req.Action == "pause" && slices.Contains([]string{"active", "continuing", "awaiting-native-observation"}, document.State) && document.ExecutionAuthorizedRevision == document.RequestedRevision {
			document.AgentPauseRevision = document.RequestedRevision
		}

		if human && (intent == nil || len(intent.RemainingSteps) == 0) && (req.Action == "resume" || req.Action == "start" || (req.Action == "approve" && req.StartBy == "human")) {
			document.HumanPaused = false
		}
		// Metadata does not change the authority of the executing native goal.
		if req.Action != "evidence" && req.Action != "propose" {
			document.ControlVersion++
		}
		if document.Mode != "muxterm-work" {
			document.Gap = goalCapabilityGap(chat.Harness)
		}
		status := "dispatching"
		if !supportsNativeGoalControl(chat.Harness) && document.Mode != "muxterm-work" {
			status = "unsupported"
		}
		if req.Action == "evidence" || req.Action == "propose" {
			status = "recorded"
		}
		if intent != nil && len(intent.RemainingSteps) > 0 {
			status = "blocked"
		}
		if intent != nil {
			for i := range document.Blockers {
				b := &document.Blockers[i]
				if b.WorkID == intent.WorkID && b.Status == "blocked" && slices.Contains(intent.BlockedSteps, b.StepID) {
					now := time.Now().UTC()
					b.Status, b.ResolvedAt, b.Evidence = "resolved", &now, "Explicit human resume input "+intent.InputID
				}
			}
		}
		if req.Action == "set" || (req.Action == "approve" && req.StartBy == "human") {
			document.ExecutionAuthorizedRevision = document.RequestedRevision
			if req.Action == "approve" {
				nativeAction = "resume"
			}
		}
		document.Receipts = append(document.Receipts, goalReceipt{ID: req.ClientRef, HumanIntent: intent, ControlVersion: document.ControlVersion, Action: req.Action, Objective: objective, Evidence: req.Evidence, Revision: document.RequestedRevision, Actor: actor, Status: status, ProposalID: req.ProposalID, StartBy: req.StartBy, At: time.Now().UTC()})
		recorded = true
		if intent != nil && len(intent.RemainingSteps) == 0 {
			document.State = "resuming"
		}
		admitted = status == "dispatching"
		return nil
	}, true)
	if err == nil && recorded && intent != nil && intent.WorkID != "" {
		item := h.workItems[intent.WorkID]
		copy := *item
		copy.Status, copy.BlockedReason, copy.NeedsHuman = "active", "", false
		if len(intent.RemainingSteps) > 0 {
			copy.Status, copy.BlockedReason, copy.NeedsHuman = item.Status, item.BlockedReason, item.NeedsHuman
		}
		if intent.HeldByHuman && len(intent.RemainingSteps) == 0 {
			copy.HeldByHuman, copy.Readiness = false, "ready"
		}
		copy.Plan = slices.Clone(item.Plan)
		for index := range copy.Plan {
			if slices.Contains(intent.BlockedSteps, copy.Plan[index].ID) {
				copy.Plan[index].Status = "in_progress"
			}
		}
		if len(intent.BlockedSteps) > 0 {
			copy.PlanRevision++
		}
		copy.Revision++
		copy.UpdatedAt = time.Now().UTC()
		copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{ID: sdkID(), ClientRef: "human-resume:" + req.ClientRef,
			At: copy.UpdatedAt, Actor: sdkWorkActor{Kind: "human"}, Summary: "Human instruction resolved the covered blocker and requested resume",
			Text: "Source " + intent.Source + ", input " + intent.InputID + "; goal control receipt " + req.ClientRef + ". Native acknowledgement is recorded separately in the goal ledger.", Status: copy.Status})
		if saveErr := h.saveWorkLocked(&copy); saveErr != nil {
			admitted = false
			document, err = h.goals.update(chat, func(document *goalDocument) error {
				for index := range document.Receipts {
					if document.Receipts[index].ID == req.ClientRef {
						document.Receipts[index].Status = "failed"
						document.Receipts[index].Detail = "Work synchronization failed before native dispatch: " + saveErr.Error()
					}
				}
				document.State, document.HumanPaused = "uncertain", intent.HumanPaused
				return nil
			})
		}
	}
	var resumedWork *sdkWorkItem
	if intent != nil && intent.WorkID != "" {
		if item := h.workItems[intent.WorkID]; item != nil {
			copy := *item
			resumedWork = &copy
		}
	}
	h.mu.Unlock()
	if err != nil {
		status := http.StatusServiceUnavailable
		var rejection *goalRequestError
		if errors.As(err, &rejection) {
			status = rejection.status
		} else if errors.Is(err, errGoalConflict) {
			status = http.StatusConflict
		}
		http.Error(w, err.Error(), status)
		return
	}
	if admitted {
		condition := document.Revisions[len(document.Revisions)-1].Condition
		paused := document.HumanPaused || document.State == "paused" && nativeAction != "resume"
		if req.Action == "approve" {
			nativeAction = "set"
			paused = req.StartBy != "human"
		}
		go h.dispatchGoal(chat, req.ClientRef, nativeAction, condition, paused, document.RequestedRevision, document.ControlVersion, "")
	}
	if intent != nil {
		status := "pending"
		for _, receipt := range document.Receipts {
			if receipt.HumanIntent != nil && receipt.HumanIntent.SourceChatID == intent.SourceChatID && receipt.HumanIntent.InputID == intent.InputID {
				status = receipt.Status
			}
		}
		writeSDKJSON(w, http.StatusAccepted, map[string]any{"status": status, "goal": document, "work": resumedWork})
		return
	}
	writeSDKJSON(w, http.StatusAccepted, document)
}

func (h *sdkChatHost) waitForCopilotIdle(ctx context.Context, chatID string) error {
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	var lastErr error
	for {
		h.mu.Lock()
		running := h.running
		chat := h.chats[chatID]
		locallyActive := chat != nil && (chat.State == "working" || chat.State == "starting")
		h.mu.Unlock()
		if !running {
			if !locallyActive {
				return nil
			}
		} else {
			checkCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			busy, err := h.sharedBusy(checkCtx)
			cancel()
			if err == nil {
				if !slices.Contains(busy, chatID) {
					return nil
				}
			} else {
				lastErr = err
			}
		}
		select {
		case <-ctx.Done():
			if lastErr != nil {
				return fmt.Errorf("Copilot turn did not reach a safe boundary; native goal control was not sent because idleness could not be confirmed: %v: %w", lastErr, ctx.Err())
			}
			return fmt.Errorf("Copilot turn did not reach a safe boundary; native goal control was not sent: %w", ctx.Err())
		case <-ticker.C:
		}
	}
}

func (h *sdkChatHost) dispatchGoal(chat sdkChat, receiptID, action, objective string, paused bool, revision, controlVersion int, workID string) {
	h.goalDispatch.mu.Lock()
	if h.goalDispatch.closed {
		h.goalDispatch.mu.Unlock()
		return
	}
	h.goalDispatch.wg.Add(1)
	h.goalDispatch.mu.Unlock()
	defer h.goalDispatch.wg.Done()
	h.workSendMu.RLock()
	defer h.workSendMu.RUnlock()
	h.mu.Lock()
	currentChat := h.chats[chat.ID]
	archived := currentChat == nil || currentChat.Archived
	fenceErr := h.checkGoalResumeDispatchLocked(chat, receiptID, revision, controlVersion)
	if document, readErr := h.goals.currentState(chat); readErr != nil {
		fenceErr = readErr
	} else if document.Mode == "muxterm-work" || !supportsNativeGoalControl(chat.Harness) {
		fenceErr = errors.New("application-owned goal execution is retired; no native command was sent")
	}
	h.mu.Unlock()
	if archived {
		return
	}
	if fenceErr != nil {
		_, _ = h.goals.update(chat, func(document *goalDocument) error {
			for index := range document.Receipts {
				if document.Receipts[index].ID == receiptID && document.Receipts[index].Status == "dispatching" {
					document.Receipts[index].Status = "failed"
					document.Receipts[index].Detail = fenceErr.Error()
				}
			}
			if document.ControlVersion == controlVersion {
				document.State = "uncertain"
			}
			return nil
		})
		h.reconcileGoalResumeFailure(chat, receiptID)
		return
	}
	ctx, cancel := context.WithTimeout(h.goalDispatch.ctx, 45*time.Second)
	defer cancel()
	ctx = context.WithValue(ctx, goalControlContextKey{}, true)
	var err error
	if chat.Harness == "copilot" && action != "pause" && chat.Goal == "" {
		err = h.waitForCopilotIdle(ctx, chat.ID)
	}
	if err == nil {
		err = h.resume(ctx, &chat)
	}
	var result json.RawMessage
	if err == nil && workID != "" {
		h.mu.Lock()
		item := h.workItems[workID]
		if !h.workKickoffEligibleLocked(item) || receiptID != "work-start-goal:"+workID+":"+item.Dispatch.ClientRef || item.Dispatch.SessionID != chat.ID {
			err = errors.New("Work changed before native goal activation")
		} else {
			goal, readErr := h.goals.update(chat, nil)
			if readErr != nil {
				err = readErr
			} else if goal.HumanPaused || goal.ControlVersion != controlVersion || goal.RequestedRevision != revision {
				err = errors.New("Goal control changed before native Work activation")
			}
		}
		h.mu.Unlock()
	}
	if err == nil {
		params := map[string]any{"sessionId": chat.ID, "action": action, "objective": objective, "paused": paused, "revision": revision, "goalControlVersion": controlVersion}
		params["origin"] = "automatic"
		if document, readErr := h.goals.currentState(chat); readErr == nil {
			for _, receipt := range document.Receipts {
				if receipt.ID == receiptID && strings.HasPrefix(receipt.Actor, "human") {
					params["origin"] = "user"
				}
			}
		}
		if workID != "" {
			params["instructions"] = nativeWorkInstructions
		}
		result, err = h.call(ctx, "goal", params)
	}
	if err == nil && action == "pause" && strings.HasPrefix(receiptID, "human-work-complete:") {
		h.mu.Lock()
		working := h.chats[chat.ID] != nil && h.chats[chat.ID].State == "working"
		h.mu.Unlock()
		if working {
			_, err = h.call(ctx, "interrupt", map[string]any{"sessionId": chat.ID})
			if err != nil {
				h.mu.Lock()
				settled := h.chats[chat.ID] != nil && h.chats[chat.ID].State == "ready"
				h.mu.Unlock()
				if settled {
					err = nil
				}
			}
		}
	}
	var native struct {
		Unsupported        bool    `json:"unsupported"`
		Message            string  `json:"message"`
		GoalState          string  `json:"goalState"`
		Goal               *string `json:"goal"`
		GoalControlVersion int     `json:"goalControlVersion"`
		Raw                struct {
			Revision   int    `json:"revision"`
			Source     string `json:"source"`
			Action     string `json:"action"`
			StopReason string `json:"stopReason"`
		} `json:"raw"`
	}
	if err == nil && len(result) > 0 {
		_ = json.Unmarshal(result, &native)
	}
	clearAcknowledged := native.GoalState == "cleared" && native.Goal != nil && *native.Goal == ""
	if chat.Harness == "antigravity" {
		// Native cancellation and the controller hold are distinct. Only this
		// Clear's settled, bound native receipt can release the existing hold.
		clearAcknowledged = slices.Contains([]string{"cancelled", "complete"}, native.GoalState) &&
			native.Goal != nil && *native.Goal == objective && native.GoalControlVersion == controlVersion &&
			native.Raw.Revision == revision && native.Raw.Source == "agy-acp-goal-hold" &&
			native.Raw.Action == "clear" && native.Raw.StopReason == "end_turn"

	}
	if err == nil && action == "clear" && !native.Unsupported && !clearAcknowledged {
		err = errors.New("Native Clear did not confirm the current goal; inspect its receipt before trying again")

	}
	_, saveErr := h.goals.update(chat, func(document *goalDocument) error {
		for index := range document.Receipts {
			receipt := &document.Receipts[index]
			if receipt.ID != receiptID {
				continue
			}
			receipt.Status = "acknowledged"
			receipt.Native = result
			if err == nil && !native.Unsupported && action == "clear" && clearAcknowledged &&
				document.ControlVersion == controlVersion && document.RequestedRevision == revision && receipt.Revision == revision {
				// A confirmed explicit human Clear ends the old goal's hold.
				// A failed Clear or a newer Pause never releases it.

				document.AgentPauseRevision = 0
				if strings.HasPrefix(receipt.Actor, "human") {
					document.HumanPaused = false
				}
			}
			if native.Unsupported {
				receipt.Status = "unsupported"
				receipt.Detail = native.Message
				document.Gap = native.Message
			}
			if err != nil {
				receipt.Status = "uncertain"
				receipt.Detail = err.Error()
				if document.ControlVersion == controlVersion {
					document.Gap = "Native control unconfirmed: " + err.Error()
					if document.NativeGoal == nil || document.NativeGoal.At.Before(receipt.At) {
						document.State = "uncertain"
					}
				}
			}
		}
		return nil
	})
	if saveErr != nil {
		h.appendEvent(sdkEvent{SessionID: chat.ID, Type: "session.uncertain", Message: "Goal receipt persistence failed: " + saveErr.Error()})
	}
	if saveErr == nil {
		h.reconcileGoalResumeFailure(chat, receiptID)
	}
	if err == nil && saveErr == nil && !native.Unsupported {
		var snapshot sdkEvent
		if json.Unmarshal(result, &snapshot) == nil && snapshot.Goal != nil && snapshot.GoalState != "" {
			snapshot.SessionID, snapshot.Type, snapshot.GoalControlVersion, snapshot.Raw = chat.ID, "goal.snapshot", &controlVersion, result
			if snapshot.GoalNativeID == "" {
				snapshot.GoalNativeID = chat.NativeID
			}
			h.appendEvent(snapshot)
		}
	}
}
