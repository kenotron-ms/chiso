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
	ID          string                         `json:"id"`
	Key         string                         `json:"key"`
	Chats       map[string]*chatRecoveryTarget `json:"chats"`
	Occurrences map[string]bool                `json:"occurrences"`
	Revision    int                            `json:"revision"`
	Resolved    bool                           `json:"resolved"`
}
type chatRecoveryTarget struct {
	EventID      string   `json:"eventId"`
	GenerationID string   `json:"generationId,omitempty"`
	InputIDs     []string `json:"inputIds,omitempty"`
	State        string   `json:"state"` // checking, required, recovered
	Evidence     string   `json:"evidence,omitempty"`
	Attempts     int      `json:"attempts"`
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
		for id, target := range incident.Chats {
			if target.State == "checking" {
				go h.reconcileInterruptedTurn(incident.ID, id, target.EventID)
			}
		}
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
	if event.Type == "error" && event.Recovery == "" && h.automaticWorkRecoveryLocked(chat.ID) {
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
	for _, prior := range h.recoveryIncidents {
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
	target := &chatRecoveryTarget{EventID: event.ID, GenerationID: generation, InputIDs: inputs, State: "checking"}
	incident.Chats[chat.ID] = target
	event.Recovery = "checking"
	chat.RecoveryChecking = true
	h.saveRecoveryIncidentsLocked()
	go h.reconcileInterruptedTurn(incident.ID, chat.ID, event.ID)
	return false
}
func chatActionableError(message string) string {
	// Keep explicit sign-in guidance, while raw provider stacks stay in diagnostics.
	if strings.Contains(message, "authentication failed.") {
		return message
	}
	return "The turn could not finish. Open the chat to inspect its diagnostics and current work before deciding what to retry."
}

func (h *sdkChatHost) publishRecoveryIncidentLocked(incident *chatRecoveryIncident) {
	ids := []string{}
	allRecovered := true
	checking := false
	for id, target := range incident.Chats {
		if target.State != "recovered" {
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
		h.saveRecoveryIncidentsLocked()
		return
	}
	incident.Resolved = allRecovered
	incident.Revision++
	h.saveRecoveryIncidentsLocked()
	sort.Strings(ids)
	detail := "The interrupted turn could not be confirmed from native receipts. Open the chat, inspect current work and tool results, then choose Continue if work remains. Accepted input was not resent."
	title := "Interrupted chat needs attention"
	if len(ids) > 1 {
		title = fmt.Sprintf("%d interrupted chats need attention", len(ids))
		detail = fmt.Sprintf("%d chats share an interrupted runtime. Open the affected chats, inspect current work and tool results, then choose Continue where work remains. Accepted inputs were not resent.", len(ids))
	}
	if len(incident.Occurrences) > 1 {
		detail = fmt.Sprintf("%d runtime interruptions. ", len(incident.Occurrences)) + detail
	}
	workID := ""
	var workRefs []string
	for _, item := range h.workItems {
		if item.Recovery != nil && item.Recovery.State == "exhausted" && slices.Contains(ids, workRecoveryChat(item)) {
			workRefs = append(workRefs, fmt.Sprintf("%s (%d recovery attempts)", item.Reference, item.Recovery.Attempts))
			if workID == "" {
				workID = item.ID
			}
		}
	}
	if len(workRefs) > 0 {
		sort.Strings(workRefs)
		detail = "Worker recovery needs a decision for " + strings.Join(workRefs, ", ") + ". Open Work to inspect the recorded attempts, resolve the named gate, then resume. Accepted actions were not replayed."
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
	h.upsertApplicationNotificationLocked(appNotification{ID: incident.ID, Type: "chat.incident", Severity: "error", Title: title, Detail: detail, SessionID: first, WorkID: workID, SessionIDs: ids, SessionNames: names, Revision: incident.Revision, Resolved: allRecovered})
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
		evidence := fmt.Sprintf("read-only native turn inspection: status=%s generation=%s", result.Status, result.GenerationID)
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
			document, goalErr := h.goals.update(snapshot, nil)
			if goalErr == nil && document.RequestedRevision > 0 {
				condition := ""
				for _, rev := range document.Revisions {
					if rev.Revision == document.RequestedRevision {
						condition = rev.Condition
					}
				}
				if result.Goal == nil || result.Goal.Objective != condition || document.HumanPaused && result.Goal.Status != "paused" {
					goalErr = fmt.Errorf("native goal receipt did not match the approved goal and hold")
				} else {
					version := document.ControlVersion
					h.appendEvent(sdkEvent{SessionID: id, Type: "goal.snapshot", Goal: &condition, GoalState: result.Goal.Status, GoalControlVersion: &version, Recovery: "reconciled"})
				}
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
		h.requireInterruptedTurn(incidentID, id, eventID, evidence)
		return
	}
}

func (h *sdkChatHost) recoverNativeMessage(id, generation, itemID, text, phase string) {
	h.mu.Lock()
	sent := ""
	f, err := os.Open(filepath.Join(h.dir, id+".ndjson"))
	if err == nil {
		scan := bufio.NewScanner(f)
		scan.Buffer(make([]byte, 4096), 8*1024*1024)
		for scan.Scan() {
			var e sdkEvent
			if json.Unmarshal(scan.Bytes(), &e) == nil && e.ItemID == itemID && (e.Type == "assistant.delta" || e.Type == "commentary.delta") {
				sent += e.Text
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
	if strings.HasPrefix(text, sent) && len(text) > len(sent) {
		kind := "assistant.delta"
		if phase == "commentary" {
			kind = "commentary.delta"
		}
		h.appendEvent(sdkEvent{SessionID: id, Type: kind, GenerationID: generation, ItemID: itemID, Text: text[len(sent):], Complete: true, Recovery: "reconciled"})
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
	if target == nil || target.EventID != eventID || target.State != "checking" {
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
	target.State = "required"
	target.Evidence = evidence
	generation := target.GenerationID
	h.publishRecoveryIncidentLocked(incident)
	h.mu.Unlock()
	h.appendEvent(sdkEvent{SessionID: id, Type: "session.recovery-required", IncidentKey: incidentID, InputID: eventID, GenerationID: generation, Recovery: "required", Message: "The interrupted turn could not be confirmed. Inspect current work and tool results before choosing Continue."})
}
