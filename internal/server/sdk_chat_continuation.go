package server

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

type sdkHandoffWorkContext struct {
	ID            string        `json:"id"`
	Reference     string        `json:"reference"`
	Title         string        `json:"title"`
	Brief         string        `json:"brief,omitempty"`
	Acceptance    string        `json:"acceptanceCriteria,omitempty"`
	GoalCondition string        `json:"goalCondition,omitempty"`
	Status        string        `json:"status"`
	Progress      string        `json:"progress,omitempty"`
	NextAction    string        `json:"nextAction,omitempty"`
	Plan          []sdkWorkStep `json:"plan,omitempty"`
}

// sdkHandoffEnvelope is Chiso's AHP-aligned canonical session handoff format.
// Chiso owns the authoritative agent-agnostic session state; each destination
// harness hydrates from this envelope via native replay or structured prompt.
type sdkHandoffEnvelope struct {
	Schema        string                       `json:"schema"`
	SessionID     string                       `json:"sessionId"`
	Workspace     string                       `json:"workspace,omitempty"`
	SourceHarness string                       `json:"sourceHarness"`
	TargetHarness string                       `json:"targetHarness"`
	ThroughEvent  string                       `json:"throughEventId,omitempty"`
	Reason        string                       `json:"reason,omitempty"`
	Work          []sdkHandoffWorkContext      `json:"work,omitempty"`
	Turns         []sdkChatContinuationMessage `json:"turns"`
}

func (h *sdkChatHost) handoffEnvelopePath(id string) string {
	return filepath.Join(h.dir, id+".handoff.json")
}

func (h *sdkChatHost) saveHandoffEnvelope(env sdkHandoffEnvelope) error {
	data, err := json.Marshal(env)
	if err != nil {
		return err
	}
	return atomicfile.Write(h.handoffEnvelopePath(env.SessionID), data, 0600)
}

func (h *sdkChatHost) readHandoffPrompt(id string) (string, error) {
	data, err := os.ReadFile(h.handoffEnvelopePath(id))
	if err != nil {
		return "", err
	}
	var env sdkHandoffEnvelope
	if err := json.Unmarshal(data, &env); err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("<ahp_session_handoff schema=\"" + env.Schema + "\" from=\"" + env.SourceHarness + "\" to=\"" + env.TargetHarness + "\">\n")
	if env.Reason != "" {
		b.WriteString("Handoff reason: " + env.Reason + "\n")
	}
	for _, w := range env.Work {
		b.WriteString(fmt.Sprintf("\nActive Work %s (%s): %s\n", w.Reference, w.Status, w.Title))
		if w.Brief != "" {
			b.WriteString("Brief: " + w.Brief + "\n")
		}
		if w.Acceptance != "" {
			b.WriteString("Acceptance: " + w.Acceptance + "\n")
		}
		if w.GoalCondition != "" {
			b.WriteString("Goal: " + w.GoalCondition + "\n")
		}
		if w.Progress != "" {
			b.WriteString("Progress: " + w.Progress + "\n")
		}
		if w.NextAction != "" {
			b.WriteString("Next action: " + w.NextAction + "\n")
		}
	}
	if len(env.Turns) > 0 {
		b.WriteString("\nPrevious conversation:\n")
		for _, turn := range env.Turns {
			b.WriteString(fmt.Sprintf("[%s] %s\n", turn.Role, turn.Text))
		}
	}
	b.WriteString("</ahp_session_handoff>")
	return b.String(), nil
}

type sdkChatNativeSegment struct {
	Harness  string    `json:"harness"`
	NativeID string    `json:"nativeId"`
	Provider string    `json:"provider,omitempty"`
	Model    string    `json:"model,omitempty"`
	Effort   string    `json:"effort,omitempty"`
	EndedAt  time.Time `json:"endedAt"`
}

type sdkChatContinuationMessage struct {
	Role string    `json:"role"`
	Text string    `json:"text"`
	At   time.Time `json:"at"`
}

const sdkChatContinuationBudget = 48 << 10

// continuationHistory projects completed human/assistant exchanges for the new
// runtime. The display transcript remains the authoritative, unbounded history.
func (h *sdkChatHost) continuationHistory(id, stopAfter string) ([]sdkChatContinuationMessage, string, error) {
	file, err := os.Open(filepath.Join(h.dir, id+".ndjson"))
	if err != nil {
		return nil, "", err
	}
	defer file.Close()

	var exchanges [][]sdkChatContinuationMessage
	var size int
	var through string
	var users []sdkChatContinuationMessage
	var excluded bool
	var answer strings.Builder
	var answerAt time.Time
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64<<10), 16<<20)
	for scanner.Scan() {
		var event sdkEvent
		if err := json.Unmarshal(scanner.Bytes(), &event); err != nil {
			return nil, "", fmt.Errorf("read chat history for continuation: %w", err)
		}
		switch event.Type {
		case "input.accepted":
			human := event.Origin == nil && (event.Kind == "user" || event.Kind == "steer") &&
				(event.Source == "" || event.Source == "browser")
			if !human {
				excluded = true
			}
			if human && len(users) < 2 && strings.TrimSpace(event.Text) != "" {
				users = append(users, sdkChatContinuationMessage{"user", continuationText(event.Text), event.At})
			}
		case "assistant.delta":
			if len(users) > 0 && answer.Len() < sdkChatContinuationBudget {
				answer.WriteString(event.Text[:min(len(event.Text), sdkChatContinuationBudget-answer.Len())])
				answerAt = event.At
			}
		case "turn.completed":
			if !excluded && len(users) > 0 && answer.Len() > 0 {
				exchange := append(users, sdkChatContinuationMessage{"assistant", continuationText(answer.String()), answerAt})
				exchanges = append(exchanges, exchange)
				size += continuationExchangeSize(exchange)
				for size > sdkChatContinuationBudget && len(exchanges) > 0 {
					size -= continuationExchangeSize(exchanges[0])
					exchanges = exchanges[1:]
				}
			}
			through = event.ID
			fallthrough
		case "turn.cancelled", "session.uncertain", "error":
			users = nil
			excluded = false
			answer.Reset()
			answerAt = time.Time{}
		}
		if stopAfter != "" && event.ID == stopAfter {
			break
		}
	}
	if stopAfter != "" && through != stopAfter {
		return nil, "", fmt.Errorf("saved continuation boundary is unavailable")
	}
	if err := scanner.Err(); err != nil {
		return nil, "", err
	}
	var history []sdkChatContinuationMessage
	for _, exchange := range exchanges {
		history = append(history, exchange...)
	}
	return history, through, nil
}

// Omit recognized credential forms from the transferable copy; the journal
// and its visible transcript are left intact.
var continuationCredentials = regexp.MustCompile(
	`(?is)-----BEGIN [^\n-]*PRIVATE KEY-----.*?-----END [^\n-]*PRIVATE KEY-----` +
		`|(?i:\b(?:authorization\s*:\s*(?:bearer|basic)|(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|client[_ -]?secret)\s*[:=])\s*["']?[^\s"'&,;]{6,})` +
		`|\b(?:gh[pousr]_[a-zA-Z0-9_]{20,}|github_pat_[a-zA-Z0-9_]{20,}|sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{20,}|AKIA[A-Z0-9]{16}|xox[baprs]-[a-zA-Z0-9-]{16,})\b`)

func continuationText(text string) string {
	text = continuationCredentials.ReplaceAllString(text, "[Credential omitted]")
	const messageBudget = sdkChatContinuationBudget / 4
	if len(text) <= messageBudget {
		return text
	}
	end := messageBudget
	for !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end] + "\n[Message shortened for continuation]"
}

func continuationExchangeSize(messages []sdkChatContinuationMessage) int {
	size := 0
	for _, message := range messages {
		size += len(message.Text) + 64
	}
	return size
}

func (s *Server) localContinuationMCPRequest(r *http.Request) bool {
	return r.Header.Get("X-Chiso-Origin") == "" && r.Header.Get("X-Chiso-Remote-Chat") == "" &&
		strings.HasPrefix(r.URL.Path, "/api/sdk-chats/") && strings.HasSuffix(r.URL.Path, "/continue") &&
		s.agentChatRequest(r)
}

func (s *Server) handleSDKChatContinuation(w http.ResponseWriter, r *http.Request) {
	localMCP := s.localContinuationMCPRequest(r)
	if !humanBrowserRequest(r) && !localMCP && !s.agentChatRequest(r) && !s.remoteChatBridgeRequest(r) {
		http.Error(w, "Switch harnesses from a signed-in browser, remote bridge, or Chiso MCP client.", http.StatusForbidden)
		return
	}
	if r.Method == http.MethodGet {
		h := s.sdkChats
		h.mu.Lock()
		chat := h.chats[r.PathValue("id")]
		if chat == nil {
			h.mu.Unlock()
			http.NotFound(w, r)
			return
		}
		snapshot := *chat
		h.mu.Unlock()
		writeSDKJSON(w, http.StatusOK, snapshot)
		return
	}
	var req struct {
		Harness, ExpectedHarness, ExpectedNativeID, Provider, Model, Effort, Reason string
	}
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req) != nil ||
		!sdkContinuationPair(req.ExpectedHarness, req.Harness) {
		http.Error(w, "Choose a different supported destination harness.", http.StatusBadRequest)
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if len(req.Reason) > 1024 {
		req.Reason = req.Reason[:1024]
	}

	h := s.sdkChats
	id := r.PathValue("id")
	h.workSendMu.Lock()
	defer h.workSendMu.Unlock()
	adapter := h.adapterLock(id)
	if !adapter.TryLock() {
		http.Error(w, "Wait for the chat's pending operation to finish.", http.StatusConflict)
		return
	}
	defer adapter.Unlock()
	migration := h.migrationLock(id)
	migration.Lock()
	defer migration.Unlock()

	h.mu.Lock()
	chat := h.chats[id]
	if chat == nil {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	source := *chat
	var activeWork []sdkHandoffWorkContext
	var activeWorkIDs []string
	for _, item := range h.workItems {
		if item != nil && item.OwnerSessionID == id && item.Status == "active" {
			activeWorkIDs = append(activeWorkIDs, item.ID)
			activeWork = append(activeWork, sdkHandoffWorkContext{
				ID:            item.ID,
				Reference:     item.Reference,
				Title:         item.Title,
				Brief:         item.Brief,
				Acceptance:    item.Acceptance,
				GoalCondition: item.GoalCondition,
				Status:        item.Status,
				Progress:      item.Progress,
				NextAction:    item.NextAction,
				Plan:          slices.Clone(item.Plan),
			})
		}
	}
	h.mu.Unlock()

	switch {
	case source.Harness != req.ExpectedHarness || source.NativeID != req.ExpectedNativeID:
		http.Error(w, "The active harness changed. Refresh the chat before switching.", http.StatusConflict)
		return
	case source.State != "ready" || source.Archived || source.NativeID == "" || source.BranchPending || source.UpdateRecoveryUnix != 0:
		http.Error(w, "Finish the current turn and resolve any interrupted input before switching.", http.StatusConflict)
		return
	case !sdkContains(sdkPermissions(req.Harness), sdkPermission(&source)) || !sdkContains(sdkModes(req.Harness), sdkMode(&source)):
		http.Error(w, "The destination cannot preserve this chat's permission or mode.", http.StatusConflict)
		return
	}
	goal, err := h.goals.update(source, nil)
	if err != nil {
		http.Error(w, "Couldn't verify the chat's goal state.", http.StatusServiceUnavailable)
		return
	}
	if slices.ContainsFunc(goal.Receipts, func(receipt goalReceipt) bool {
		return receipt.Status == "dispatching" || receipt.Status == "requested"
	}) {
		http.Error(w, "Wait for in-flight goal updates to finish before switching harnesses.", http.StatusConflict)
		return
	}
	hasActiveWorkOrGoal := len(activeWorkIDs) > 0 || source.Goal != "" || goal.Mode != "" || (goal.RequestedRevision != 0 && goal.State != "cleared")

	pending, err := h.unresolvedPeerControlLocked(id)
	if err != nil {
		http.Error(w, "Couldn't verify that all chat inputs are settled.", http.StatusInternalServerError)
		return
	}
	if pending {
		http.Error(w, "Wait for pending chat input to finish before switching.", http.StatusConflict)
		return
	}
	history, through, err := h.continuationHistory(id, "")
	if err != nil || (len(history) == 0 && !hasActiveWorkOrGoal) {
		http.Error(w, "No completed conversation history is available for continuation.", http.StatusConflict)
		return
	}

	envelope := sdkHandoffEnvelope{
		Schema:        "ahp-handoff/1",
		SessionID:     id,
		Workspace:     source.ProjectPath,
		SourceHarness: source.Harness,
		TargetHarness: req.Harness,
		ThroughEvent:  through,
		Reason:        req.Reason,
		Work:          activeWork,
		Turns:         history,
	}
	// For harnesses that hydrate from the history array directly, prepend a
	// concise AHP handoff summary when transferring active Work or a handoff note.
	preparedHistory := slices.Clone(history)
	if len(activeWork) > 0 || req.Reason != "" {
		var hdr strings.Builder
		hdr.WriteString("[AHP Session Handoff from " + source.Harness + " to " + req.Harness + "]")
		if req.Reason != "" {
			hdr.WriteString("\nReason: " + req.Reason)
		}
		for _, w := range activeWork {
			hdr.WriteString(fmt.Sprintf("\nActive %s (%s): %s", w.Reference, w.Status, w.Title))
			if w.Acceptance != "" {
				hdr.WriteString("\nAcceptance: " + w.Acceptance)
			}
			if w.GoalCondition != "" {
				hdr.WriteString("\nGoal: " + w.GoalCondition)
			}
			if w.NextAction != "" {
				hdr.WriteString("\nNext action: " + w.NextAction)
			}
		}
		preparedHistory = append([]sdkChatContinuationMessage{{Role: "user", Text: hdr.String(), At: time.Now().UTC()}}, preparedHistory...)
	}

	// If the browser closes mid-request, let the bounded handoff reach an
	// authoritative result. A retry must match the original native pointer.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 90*time.Second)
	defer cancel()
	if !s.eligibleNewChatHarness(ctx, req.Harness) {
		http.Error(w, "The destination harness is unavailable. Check AI Settings.", http.StatusUnprocessableEntity)
		return
	}
	prepared, err := h.call(ctx, "prepare-continuation", map[string]any{
		"sessionId": id, "harness": req.Harness, "cwd": source.ProjectPath,
		"sourceFolders": source.SourceFolders, "originToken": h.chatOriginToken(id),
		"history": preparedHistory, "provider": req.Provider, "model": req.Model, "effort": req.Effort, "title": source.Title,
		"permission": sdkPermission(&source), "mode": sdkMode(&source),
	})
	if err != nil {
		http.Error(w, "Couldn't prepare the destination. "+err.Error(), http.StatusBadGateway)
		return
	}
	var target struct{ NativeID, Provider, Model, Effort, ContinuationAttachment string }
	if json.Unmarshal(prepared, &target) != nil || target.NativeID == "" || target.Model == "" {
		http.Error(w, "The destination did not return a native session and model.", http.StatusBadGateway)
		return
	}

	if _, err := h.call(ctx, "close", map[string]any{
		"sessionId": id, "expectedHarness": source.Harness, "expectedNativeId": source.NativeID,
		"cwd": source.ProjectPath, "sourceFolders": source.SourceFolders, "permission": sdkPermission(&source),
		"allowActiveGoal": hasActiveWorkOrGoal,
	}); err != nil {
		http.Error(w, "Couldn't detach the source harness. "+err.Error(), http.StatusConflict)
		return
	}

	needsEnvelopeFile := req.Harness == "antigravity" || req.Harness == "copilot" || req.Harness == "pi" || req.Harness == "deepseek"
	if needsEnvelopeFile {
		if err := h.saveHandoffEnvelope(envelope); err != nil {
			http.Error(w, "Couldn't persist handoff envelope: "+err.Error(), http.StatusInternalServerError)
			return
		}
	}

	now := time.Now().UTC()
	h.mu.Lock()
	updated := *chat
	updated.PriorNativeSegments = append(slices.Clone(chat.PriorNativeSegments), sdkChatNativeSegment{
		Harness: source.Harness, NativeID: source.NativeID, Provider: source.Provider,
		Model: source.Model, Effort: source.Effort, EndedAt: now,
	})
	updated.Harness, updated.NativeID = req.Harness, target.NativeID
	updated.NativeOwned = true
	if req.Harness == "antigravity" {
		updated.RuntimeFlavor = "agy-cli-acp"
	} else {
		updated.RuntimeFlavor = ""
	}
	updated.Provider = map[string]string{
		"codex": "openai", "opencode": "configured", "claude": "anthropic",
		"copilot": "github", "antigravity": "configured", "pi": "configured", "deepseek": "configured",
	}[req.Harness]
	if req.Harness == "amplifier-unified" && target.Provider != "" {
		updated.Provider = target.Provider
	}
	updated.Model, updated.Effort = target.Model, target.Effort
	updated.NativeContextThrough = through
	updated.ContinuationAttachment = target.ContinuationAttachment
	updated.HandoffPending = needsEnvelopeFile
	if err := h.saveLocked(&updated); err != nil {
		h.mu.Unlock()
		http.Error(w, "Couldn't save the switch. The source can be reopened.", http.StatusInternalServerError)
		return
	}
	*chat = updated

	// Transfer active Work ownership metadata and record the handoff receipt.
	for _, workID := range activeWorkIDs {
		if item := h.workItems[workID]; item != nil && item.OwnerSessionID == id {
			copy := *item
			copy.Handoffs = append(slices.Clone(copy.Handoffs), sdkWorkHandoff{
				At:          now,
				FromHarness: source.Harness,
				FromModel:   source.Model,
				ToHarness:   updated.Harness,
				ToModel:     updated.Model,
				Reason:      req.Reason,
			})
			if copy.Dispatch != nil {
				d := *copy.Dispatch
				d.Configuration = &sdkWorkConfiguration{
					Harness:  updated.Harness,
					Provider: updated.Provider,
					Bundle:   updated.Bundle,
					Model:    updated.Model,
					Effort:   updated.Effort,
				}
				if !supportsNativeGoalControl(updated.Harness) {
					d.GoalMode = "muxterm-work"
				}
				d.UpdatedAt = now
				copy.Dispatch = &d
			}
			copy.UpdatedAt = now
			if err := h.saveWorkLocked(&copy); err == nil {
				h.workItems[workID] = &copy
			}
		}
	}

	h.notifyCatalogLocked(id)
	h.mu.Unlock()

	if hasActiveWorkOrGoal {
		_, _ = h.goals.update(updated, func(doc *goalDocument) error {
			doc.Harness = updated.Harness
			if doc.Mode != "muxterm-work" && !supportsNativeGoalControl(updated.Harness) && (doc.RequestedRevision != 0 || len(activeWorkIDs) > 0) {
				doc.Mode = "muxterm-work"
			}
			return nil
		})
	}

	h.appendEvent(sdkEvent{SessionID: id, Type: "session.harness.changed",
		Raw: json.RawMessage(jsonString(map[string]string{
			"harness": updated.Harness, "nativeId": updated.NativeID,
			"provider": updated.Provider, "model": updated.Model, "effort": updated.Effort,
			"reason": req.Reason, "schema": "ahp-handoff/1",
		}))})
	writeSDKJSON(w, http.StatusOK, updated)
}

func sdkContinuationPair(source, target string) bool {
	return source != target && sdkContinuationHarness(source) && sdkContinuationHarness(target)
}

func sdkContinuationHarness(harness string) bool {
	switch harness {
	case "codex", "opencode", "claude", "amplifier-unified", "antigravity", "copilot", "pi", "deepseek":
		return true
	default:
		return false
	}
}
