package server

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

// Diagnostics remain in the chat journal. Only a failed reconciliation creates
// a notification. Persist the correlation and attempts independently of the
// browser so a reload, second window, or server restart cannot mint new notices.
type chatRecoveryIncident struct {
	WorkNotificationID    string                         `json:"workNotificationId,omitempty"`
	ID                    string                         `json:"id"`
	Key                   string                         `json:"key"`
	Chats                 map[string]*chatRecoveryTarget `json:"chats"`
	Sources               map[string]bool                `json:"sources,omitempty"`
	AttentionVersion      int                            `json:"attentionVersion,omitempty"`
	RequiredEvents        map[string]bool                `json:"requiredEvents,omitempty"`
	NotifiedAt            time.Time                      `json:"notifiedAt,omitzero"`
	ActionableOccurrences map[string]bool                `json:"actionableOccurrences,omitempty"`
	Occurrences           map[string]bool                `json:"occurrences"`
	Revision              int                            `json:"revision"`
	Resolved              bool                           `json:"resolved"`
}
type chatRecoveryTarget struct {
	running      bool
	Occurrence   string    `json:"occurrence,omitempty"`
	EventID      string    `json:"eventId"`
	GenerationID string    `json:"generationId,omitempty"`
	InputIDs     []string  `json:"inputIds,omitempty"`
	State        string    `json:"state"` // checking, required, recovered
	Evidence     string    `json:"evidence,omitempty"`
	Attempts     int       `json:"attempts"`
	NextCheckAt  time.Time `json:"nextCheckAt,omitzero"`
}

func (h *sdkChatHost) saveRecoveryIncidentsLocked() {
	data, err := json.Marshal(h.recoveryIncidents)
	if err == nil {
		err = atomicfile.Write(filepath.Join(h.dir, "recovery-incidents.json"), data, 0600)
	}
	if err != nil {
		log.Printf("save chat recovery incidents: %v", err)
	}
}
func (h *sdkChatHost) loadRecoveryIncidents() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.recoveryIncidents = map[string]*chatRecoveryIncident{}
	data, err := os.ReadFile(filepath.Join(h.dir, "recovery-incidents.json"))
	if err == nil {
		err = json.Unmarshal(data, &h.recoveryIncidents)
	}
	if err != nil && !os.IsNotExist(err) {
		log.Printf("load chat recovery incidents: %v", err)
	}
	if h.recoveryIncidents == nil {
		h.recoveryIncidents = map[string]*chatRecoveryIncident{}
	}
	for _, incident := range h.recoveryIncidents {
		if incident.ActionableOccurrences == nil {
			incident.ActionableOccurrences = map[string]bool{}
			for _, target := range incident.Chats {
				if target.State == "required" {
					for key := range incident.Occurrences {
						incident.ActionableOccurrences[key] = true
					}
					break
				}
			}
		}
		if incident.RequiredEvents == nil {
			incident.RequiredEvents = map[string]bool{}
			for _, target := range incident.Chats {
				if target.State == "required" {
					incident.RequiredEvents[target.EventID] = true
				}
			}
			if len(incident.RequiredEvents) > 0 {
				incident.AttentionVersion = len(incident.Occurrences)
			}
		}
	}
	for _, incident := range h.recoveryIncidents {
		for id, target := range incident.Chats {
			if chat := h.chats[id]; chat != nil && h.closedWorkOwnsInterruptedTurnLocked(chat) {
				target.State = "recovered"
				target.Evidence = "The exact Work execution was already closed by an authoritative decision."
				chat.RecoveryChecking = false
				_ = h.saveLocked(chat)
			}
			if target.State == "checking" || target.State == "retry-check" {
				target.State = "checking"
				go h.reconcileInterruptedTurn(incident.ID, id, target.EventID)
			}
		}
		h.publishRecoveryIncidentLocked(incident)
	}
}

// Caller holds h.mu. Use the last accepted generation, never the latest native
// turn or chat title, as reconciliation authority. Empty generation stays unknown.
func (h *sdkChatHost) interruptedGenerationLocked(id string) (string, []string) {
	f, err := os.Open(filepath.Join(h.dir, id+".ndjson"))
	if err != nil {
		return "", nil
	}
	defer f.Close()
	generation := ""
	var inputs []string
	scan := bufio.NewScanner(f)
	scan.Buffer(make([]byte, 4096), 8*1024*1024)
	for scan.Scan() {
		var e sdkEvent
		if json.Unmarshal(scan.Bytes(), &e) != nil {
			continue
		}
		switch e.Type {
		case "input.accepted":
			if e.GenerationID != "" && e.GenerationID != generation {
				inputs = nil
			}
			if e.GenerationID != "" {
				generation = e.GenerationID
			}
			if e.InputID != "" {
				inputs = append(inputs, e.InputID)
			}
		case "turn.started":
			if e.GenerationID != "" {
				generation = e.GenerationID
			}
		case "turn.completed", "turn.cancelled":
			generation = ""
			inputs = nil
		}
	}
	if scan.Err() != nil {
		return "", nil
	}
	return generation, inputs
}

func (h *sdkChatHost) observeRecoveryNotificationLocked(chat *sdkChat, event *sdkEvent) bool {
	if event.Type == "turn.completed" {
		for _, incident := range h.recoveryIncidents {
			if incident.Key == "access:"+chat.ID && !incident.Resolved {
				if target := incident.Chats[chat.ID]; target != nil {
					target.State = "recovered"
					target.Evidence = "A successful turn confirmed access after correction."
					h.publishRecoveryIncidentLocked(incident)
				}
			}
		}
	}
	if event.Type == "error" && recoveryNeedsAccess(event.Message) && !h.recoveryClosing {
		h.observeChatAccessLocked(chat, event)
		return false
	}
	// A supported native reattach can wake the already approved Work goal
	// before the scheduler needs to admit an explicit recovery instruction.
	if event.Type == "turn.started" && h.automaticWorkRecoveryLocked(chat.ID) {
		if incident, target := h.workRecoveryTargetLocked(chat.ID); target != nil && (target.State == "checking" || target.State == "work-recovery") && event.GenerationID != "" && event.GenerationID != target.GenerationID {
			target.State = "recovered"
			target.Evidence = "Observed the approved native Work goal resume in generation " + event.GenerationID
			h.publishRecoveryIncidentLocked(incident)
		}
	}
	// A terminal receipt for the same generation closes only its own incident.
	if event.Type == "turn.completed" || event.Type == "turn.cancelled" || event.Type == "input.accepted" {
		for _, incident := range h.recoveryIncidents {
			target := incident.Chats[chat.ID]
			if target == nil || target.State == "recovered" {
				continue
			}
			same := event.GenerationID != "" && target.GenerationID == event.GenerationID
			// A deliberately admitted new input settles the old attention requirement;
			// it is not proof that an old external action failed or was safe to replay.
			if same && event.Type != "input.accepted" || event.Type == "input.accepted" && (event.Source == "recovery" || event.Origin != nil && event.Origin.Type == "work-recovery") {
				target.State = "recovered"
				target.Evidence = "Observed " + event.Type
				h.publishRecoveryIncidentLocked(incident)
			}
		}
	}
	if event.Type == "error" && event.Recovery == "" && (h.automaticWorkRecoveryLocked(chat.ID) || automaticRecoveryFailure(event.Message)) {
		event.Type = "session.uncertain"
		event.Kind = "runtime-error"
	}
	if event.Type == "error" {
		// Reconciled native failure still needs intervention, through the grouped notice.
		if event.Recovery != "reconciled" && !h.recoveryClosing {
			h.notifyApplicationLocked(appNotification{ID: "chat:" + event.ID, Type: "chat.error", Severity: "error", Title: "Chat needs attention", Detail: chatActionableError(event.Message), SessionID: chat.ID, At: event.At})
		}
		return false
	}
	if event.Type != "session.uncertain" || h.recoveryClosing {
		return false
	}
	if h.recoveryIncidents == nil {
		h.recoveryIncidents = map[string]*chatRecoveryIncident{}
	}
	key := event.IncidentKey
	if key == "" {
		key = "chat:" + chat.ID
	}
	sourceToken := "event:" + event.ID
	if event.GenerationID != "" {
		sourceToken = "generation:" + chat.ID + ":" + event.GenerationID
	}
	for _, prior := range h.recoveryIncidents {
		if prior.Sources[sourceToken] {
			return true
		}
		if target := prior.Chats[chat.ID]; target != nil && target.EventID == event.ID {
			return true
		}
	}
	var incident *chatRecoveryIncident
	for _, candidate := range h.recoveryIncidents {
		if candidate.Key == key && !candidate.Resolved {
			incident = candidate
			break
		}
	}
	if incident == nil {
		incident = &chatRecoveryIncident{ID: "recovery:" + sdkID(), Key: key, Chats: map[string]*chatRecoveryTarget{}, Occurrences: map[string]bool{}}
		h.recoveryIncidents[incident.ID] = incident
	}
	generation, inputs := h.interruptedGenerationLocked(chat.ID)
	if event.GenerationID != "" {
		generation = event.GenerationID
	}
	if len(event.InputIDs) > 0 {
		inputs = event.InputIDs
	}
	if old := incident.Chats[chat.ID]; old != nil && generation != "" && old.GenerationID == generation {
		occurrence := event.IncidentOccurrence
		if occurrence != "" && !incident.Occurrences[occurrence] {
			if incident.Sources == nil {
				incident.Sources = map[string]bool{}
			}
			incident.Sources[sourceToken] = true
			if generation != "" {
				incident.Sources["generation:"+chat.ID+":"+generation] = true
			}
			incident.Occurrences[occurrence] = true
			h.publishRecoveryIncidentLocked(incident)
		}
		return true
	}
	occurrence := event.IncidentOccurrence
	if occurrence == "" {
		occurrence = event.ID
	}
	incident.Occurrences[occurrence] = true
	if incident.Sources == nil {
		incident.Sources = map[string]bool{}
	}
	incident.Sources[sourceToken] = true
	if generation != "" {
		incident.Sources["generation:"+chat.ID+":"+generation] = true
	}
	target := &chatRecoveryTarget{Occurrence: occurrence, EventID: event.ID, GenerationID: generation, InputIDs: inputs, State: "checking"}
	incident.Chats[chat.ID] = target
	event.Recovery = "checking"
	chat.RecoveryChecking = true
	h.saveRecoveryIncidentsLocked()
	go h.reconcileInterruptedTurn(incident.ID, chat.ID, event.ID)
	return false
}

// Explicit credential failures share one persisted incident until a successful
// turn confirms correction. Repeated error frames never advance dismissal.
func (h *sdkChatHost) observeChatAccessLocked(chat *sdkChat, event *sdkEvent) {
	if h.recoveryIncidents == nil {
		h.recoveryIncidents = map[string]*chatRecoveryIncident{}
	}
	for _, incident := range h.recoveryIncidents {
		if incident.Key == "access:"+chat.ID && !incident.Resolved {
			return
		}
	}
	incident := &chatRecoveryIncident{ID: "recovery:" + sdkID(), Key: "access:" + chat.ID, Chats: map[string]*chatRecoveryTarget{}, Occurrences: map[string]bool{event.ID: true}}
	target := &chatRecoveryTarget{EventID: event.ID, GenerationID: event.GenerationID, Occurrence: event.ID, Evidence: event.Message}
	incident.Chats[chat.ID] = target
	h.recoveryIncidents[incident.ID] = incident
	h.markRecoveryRequiredLocked(incident, target)
	h.publishRecoveryIncidentLocked(incident)
}

func chatActionableError(message string) string {
	// Keep explicit sign-in guidance, while raw provider stacks stay in diagnostics.
	if strings.Contains(message, "authentication failed.") {
		return message
	}
	return "The turn could not finish. Open the chat to inspect its diagnostics and current work before deciding what to retry."
}

func (h *sdkChatHost) recoveryNotificationLocked(incident *chatRecoveryIncident) (appNotification, bool) {
	ids := []string{}
	allRecovered := true
	checking := false
	for id, target := range incident.Chats {
		if target.State != "recovered" && target.State != "held" {
			allRecovered = false
		}
		if target.State == "required" {
			ids = append(ids, id)
		}
		if target.State == "checking" {
			checking = true
		}
	}
	// Allow the shared failure fanout and all supported checks to finish first.
	if checking || len(ids) == 0 && !allRecovered {
		return appNotification{}, false
	}
	sort.Strings(ids)
	detail := "The interrupted turn could not be confirmed from native receipts. Open the chat, inspect current work and tool results, then choose Continue if work remains. Accepted input was not resent."
	title := "Interrupted chat needs attention"
	if len(ids) > 1 {
		title = fmt.Sprintf("%d interrupted chats need attention", len(ids))
		detail = fmt.Sprintf("%d chats share an interrupted runtime. Open the affected chats, inspect current work and tool results, then choose Continue where work remains. Accepted inputs were not resent.", len(ids))
	}
	if strings.HasPrefix(incident.Key, "access:") {
		id := strings.TrimPrefix(incident.Key, "access:")
		if chat := h.chats[id]; chat != nil {
			title = chat.Title + " · Access required"
			detail = "The " + chat.Harness + " provider cannot continue with its current credentials or permissions. Correct access in AI Settings, then return to the chat."
		}
	}
	workID := ""
	var workRefs []string
	workChats := map[string]bool{}
	workIDs := make([]string, 0, len(h.workItems))
	for id := range h.workItems {
		workIDs = append(workIDs, id)
	}
	sort.Strings(workIDs)
	for _, id := range workIDs {
		item := h.workItems[id]
		if item.Recovery != nil && item.Recovery.State == "exhausted" && slices.Contains(ids, workRecoveryChat(item)) {
			workChats[workRecoveryChat(item)] = true
			workRefs = append(workRefs, fmt.Sprintf("%s (%d recovery attempts)", item.Reference, item.Recovery.Attempts))
			if workID == "" {
				workID = item.ID
			}
		}
	}
	if workID != "" {
		incident.WorkNotificationID = workID
	} else {
		workID = incident.WorkNotificationID
	}
	if len(workRefs) > 0 {
		sort.Strings(workRefs)
		detail = "Worker recovery needs a decision for " + strings.Join(workRefs, ", ") + ". Open Work to inspect the recorded attempts, resolve the named gate, then resume. "
		title = "Work recovery needs attention"
		ids = slices.DeleteFunc(ids, func(id string) bool { return !workChats[id] })
		detail += "Accepted actions were not replayed."
	}
	if len(incident.ActionableOccurrences) > 1 {
		detail = fmt.Sprintf("%d runtime interruptions. ", len(incident.ActionableOccurrences)) + detail
	}
	notificationType := "chat.incident"
	resolved := allRecovered
	if workID != "" {
		notificationType = "work.attention"
		if len(workRefs) == 0 {
			resolved = true
			ids = nil
		}
	}
	names := map[string]string{}
	for _, id := range ids {
		if chat := h.chats[id]; chat != nil {
			names[id] = chat.Title
		}
	}
	first := ""
	if len(ids) > 0 {
		first = ids[0]
	}
	// Resolving an incident retracts it from unread/history surfaces; it does not
	// create a success toast or resurrect an already dismissed notice.
	return appNotification{ID: incident.ID, Type: notificationType, Severity: "error", Title: title, Detail: detail, SessionID: first, WorkID: workID, SessionIDs: ids, SessionNames: names, Occurrences: len(incident.ActionableOccurrences), Revision: incident.Revision, AttentionVersion: incident.AttentionVersion, At: incident.NotifiedAt, Resolved: resolved}, true
}

func (h *sdkChatHost) publishRecoveryIncidentLocked(incident *chatRecoveryIncident) {
	n, ready := h.recoveryNotificationLocked(incident)
	if !ready {
		h.saveRecoveryIncidentsLocked()
		return
	}
	// Global Work attention can resolve while an unrelated chat in this
	// shared incident still needs recovery. Keep native recovery independent.
	incident.Resolved = true
	for _, target := range incident.Chats {
		if target.State != "recovered" && target.State != "held" {
			incident.Resolved = false
		}
	}
	incident.Revision++
	incident.NotifiedAt = time.Now().UTC()
	h.saveRecoveryIncidentsLocked()
	n.Revision = incident.Revision
	n.At = incident.NotifiedAt
	h.upsertApplicationNotificationLocked(n)
}

func (h *sdkChatHost) reconcileInterruptedTurn(incidentID, id, eventID string) {
	// Absorb adjacent fanout frames and let a late terminal receipt win.
	select {
	case <-h.goalDispatch.ctx.Done():
		return
	case <-time.After(750 * time.Millisecond):
	}
	lock := h.adapterLock(id)
	lock.Lock()
	defer lock.Unlock()
	for attempt := 0; attempt < 3; attempt++ {
		h.mu.Lock()
		incident := h.recoveryIncidents[incidentID]
		if incident == nil {
			h.mu.Unlock()
			return
		}
		target := incident.Chats[id]
		chat := h.chats[id]
		if target == nil || target.EventID != eventID || target.State != "checking" || chat == nil || chat.Archived || h.recoveryClosing {
			h.mu.Unlock()
			return
		}
		snapshot := *chat
		generation := target.GenerationID
		inputIDs := append([]string(nil), target.InputIDs...)
		target.Attempts++
		h.saveRecoveryIncidentsLocked()
		h.mu.Unlock()
		result := struct {
			Goal *struct {
				Objective string `json:"objective"`
				Status    string `json:"status"`
			} `json:"goal"`
			Reason       string `json:"reason"`
			Status       string `json:"status"`
			GenerationID string `json:"generationId"`
			Items        []struct {
				ID    string `json:"id"`
				Type  string `json:"type"`
				Text  string `json:"text"`
				Phase string `json:"phase"`
			} `json:"items"`
		}{}
		var err error
		if generation != "" && snapshot.NativeID != "" && snapshot.Harness == "codex" {
			ctx, cancel := context.WithTimeout(h.goalDispatch.ctx, 10*time.Second)
			var raw json.RawMessage
			raw, err = h.call(ctx, "inspect-turn", map[string]any{"sessionId": id, "harness": snapshot.Harness, "nativeId": snapshot.NativeID, "generationId": generation})
			cancel()
			if err == nil {
				err = json.Unmarshal(raw, &result)
			}
		} else {
			result.Status = "unsupported"
		}
		evidence := fmt.Sprintf("read-only native turn inspection: status=%s generation=%s reason=%s", result.Status, result.GenerationID, result.Reason)
		if err != nil {
			evidence = err.Error()
		}
		h.mu.Lock()
		target = incident.Chats[id]
		if target.EventID != eventID || target.State != "checking" || h.recoveryClosing {
			h.mu.Unlock()
			return
		}
		target.Evidence = evidence
		h.saveRecoveryIncidentsLocked()
		h.mu.Unlock()
		if err == nil && result.GenerationID == generation && result.Status == "completed" {
			// Goal state must be reconciled from its own native receipt, too.
			document, goalErr := h.goals.currentState(snapshot)
			if goalErr == nil && document.RequestedRevision > 0 {
				goalCtx, cancel := context.WithTimeout(h.goalDispatch.ctx, 10*time.Second)
				goalErr = h.refreshNativeGoal(goalCtx, snapshot)
				cancel()
			}
			if goalErr != nil {
				h.requireInterruptedTurn(incidentID, id, eventID, "Turn receipt recovered; goal reconciliation: "+goalErr.Error())
				return
			}
			// Backfill only missing message suffixes, keyed by native item ID.
			for _, item := range result.Items {
				if item.Type == "agentMessage" && item.ID != "" && item.Text != "" {
					h.recoverNativeMessage(id, generation, item.ID, item.Text, item.Phase)
				}
			}
			kind := "turn.completed"
			if result.Status == "interrupted" {
				kind = "turn.cancelled"
			}
			h.appendEvent(sdkEvent{ID: "reconciled:" + eventID, SessionID: id, Type: kind, GenerationID: generation, InputIDs: inputIDs, Recovery: "reconciled", CancelReason: "agent", Message: "Interrupted connection reconciled from native turn receipt."})
			return
		}
		if attempt < 2 && result.Status != "unsupported" {
			select {
			case <-h.goalDispatch.ctx.Done():
				return
			case <-time.After(time.Second):
			}
			continue
		}
		runningReceipt := err == nil && result.GenerationID == generation && result.Status == "inProgress"
		if runningReceipt {
			h.mu.Lock()
			approvedRecovery := h.automaticWorkRecoveryLocked(id) || h.nativeGoalRecoveryAllowedLocked(h.chats[id])
			h.mu.Unlock()
			if approvedRecovery {
				// Reattach the approved goal instead of observing a stale running
				// receipt forever after its process disappeared.
				h.requireInterruptedTurn(incidentID, id, eventID, evidence)
				return
			}
			probe, cancel := context.WithTimeout(h.goalDispatch.ctx, 2*time.Second)
			raw, probeErr := h.callNode(probe, "runtime-busy", map[string]any{})
			cancel()
			var residency struct {
				ResidentIDs []string `json:"residentIds"`
			}
			runningReceipt = probeErr == nil && json.Unmarshal(raw, &residency) == nil && slices.Contains(residency.ResidentIDs, id) || probeErr != nil && automaticRecoveryFailure(probeErr.Error())
		}
		if err != nil && automaticRecoveryFailure(evidence) || runningReceipt {
			h.mu.Lock()
			if target.EventID == eventID && target.State == "checking" {
				target.State = "retry-check"
				target.NextCheckAt = time.Now().Add(time.Minute)
				h.saveRecoveryIncidentsLocked()
			}
			h.mu.Unlock()
			return
		}
		h.requireInterruptedTurn(incidentID, id, eventID, evidence)
		return
	}
}

func (h *sdkChatHost) recoverNativeMessage(id, generation, itemID, text, phase string) {
	h.mu.Lock()
	var sent strings.Builder
	f, err := os.Open(filepath.Join(h.dir, id+".ndjson"))
	if err == nil {
		scan := bufio.NewScanner(f)
		scan.Buffer(make([]byte, 4096), 8*1024*1024)
		for scan.Scan() {
			var e sdkEvent
			if json.Unmarshal(scan.Bytes(), &e) == nil && e.ItemID == itemID && (e.Type == "assistant.delta" || e.Type == "commentary.delta") {
				sent.WriteString(e.Text)
			}
		}
		if scan.Err() != nil {
			_ = f.Close()
			h.mu.Unlock()
			return
		}
		_ = f.Close()
	}
	h.mu.Unlock()
	delivered := sent.String()
	if strings.HasPrefix(text, delivered) && len(text) > len(delivered) {
		kind := "assistant.delta"
		if phase == "commentary" {
			kind = "commentary.delta"
		}
		h.appendEvent(sdkEvent{SessionID: id, Type: kind, GenerationID: generation, ItemID: itemID, Text: text[len(delivered):], Complete: true, Recovery: "reconciled"})
	}
}

func (h *sdkChatHost) requireInterruptedTurn(incidentID, id, eventID, evidence string) {
	h.mu.Lock()
	incident := h.recoveryIncidents[incidentID]
	if incident == nil || h.recoveryClosing {
		h.mu.Unlock()
		return
	}
	target := incident.Chats[id]
	if target == nil || target.EventID != eventID || (target.State != "checking" && target.State != "goal-recovery") {
		h.mu.Unlock()
		return
	}
	chat := h.chats[id]
	if chat == nil || chat.Archived {
		target.State = "recovered"
		target.Evidence = "Chat was removed from the active recovery target."
		h.publishRecoveryIncidentLocked(incident)
		h.mu.Unlock()
		return
	}
	goal, _ := h.goals.currentState(*chat)
	if goalRecoveryHeld(goal) {
		target.State = "held"
		target.Evidence = "Recovery held by the existing goal pause."
		chat := h.chats[id]
		chat.RecoveryChecking = false
		_ = h.saveLocked(chat)
		h.notifyChatSnapshotLocked(chat)
		h.publishRecoveryIncidentLocked(incident)
		h.mu.Unlock()
		return
	}
	if h.manualStopped {
		target.State = "goal-recovery"
		target.Evidence = "The runtime is intentionally stopped."
		h.saveRecoveryIncidentsLocked()
		h.mu.Unlock()
		return
	}
	if h.automaticWorkRecoveryLocked(id) {
		target.State = "work-recovery"
		target.Evidence = evidence
		h.saveRecoveryIncidentsLocked()
		h.mu.Unlock()
		if h.onWorkChange != nil {
			h.onWorkChange()
		}
		return
	}
	if target.State == "checking" && h.nativeGoalRecoveryAllowedLocked(h.chats[id]) {
		target.State = "goal-recovery"
		target.Evidence = evidence
		target.running = true
		h.saveRecoveryIncidentsLocked()
		h.mu.Unlock()
		go h.reattachNativeGoal(incidentID, id, eventID)
		return
	}
	h.markRecoveryRequiredLocked(incident, target)
	target.Evidence = evidence
	generation := target.GenerationID
	h.publishRecoveryIncidentLocked(incident)
	h.mu.Unlock()
	h.appendEvent(sdkEvent{SessionID: id, Type: "session.recovery-required", IncidentKey: incidentID, InputID: eventID, GenerationID: generation, Recovery: "required", Message: "The interrupted turn could not be confirmed. Inspect current work and tool results before choosing Continue."})
}

// Only a failure that remains actionable advances the user's dismissal fence.
// Successfully reconciled interruptions remain diagnostic occurrences only.
func (h *sdkChatHost) markRecoveryRequiredLocked(incident *chatRecoveryIncident, target *chatRecoveryTarget) {
	target.State = "required"
	if incident.RequiredEvents == nil {
		incident.RequiredEvents = map[string]bool{}
	}
	if !incident.RequiredEvents[target.EventID] {
		incident.RequiredEvents[target.EventID] = true
		incident.AttentionVersion++
	}
	if incident.ActionableOccurrences == nil {
		incident.ActionableOccurrences = map[string]bool{}
	}
	key := target.Occurrence
	if key == "" {
		key = "legacy:" + incident.ID
	}
	incident.ActionableOccurrences[key] = true
}

// A human/verified terminal Work decision settles only its original execution.
// Later turns in the same chat still receive normal recovery and escalation.
func (h *sdkChatHost) closedWorkOwnsInterruptedTurnLocked(chat *sdkChat) bool {
	if chat.TurnStartedAt.IsZero() {
		return false
	}
	goal, err := h.goals.currentState(*chat)
	if err != nil {
		return false
	}
	for _, item := range h.workItems {
		if (item.Status != "done" && item.Status != "cancelled") || !workGoalMatches(item, chat.ID, goal) {
			continue
		}
		var closedAt time.Time
		for _, update := range item.Updates {
			if (update.Status == "done" || update.Status == "cancelled") && update.At.After(closedAt) {
				closedAt = update.At
			}
		}
		if !closedAt.IsZero() && !chat.TurnStartedAt.After(closedAt) {
			return true
		}
	}
	return false
}
