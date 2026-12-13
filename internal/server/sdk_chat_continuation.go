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
)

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
	if !humanBrowserRequest(r) && !localMCP {
		http.Error(w, "Switch harnesses from a signed-in browser or the authenticated local Chiso MCP client.", http.StatusForbidden)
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
		Harness, ExpectedHarness, ExpectedNativeID, Provider, Model, Effort string
	}
	if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req) != nil ||
		!sdkContinuationPair(req.ExpectedHarness, req.Harness) {
		http.Error(w, "Choose a different supported destination harness.", http.StatusBadRequest)
		return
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
	protected := h.protectedWorkOwnerLocked(id)
	h.mu.Unlock()

	switch {
	case source.Harness != req.ExpectedHarness || source.NativeID != req.ExpectedNativeID:
		http.Error(w, "The active harness changed. Refresh the chat before switching.", http.StatusConflict)
		return
	case source.State != "ready" || source.Archived || source.NativeID == "" || source.BranchPending || source.UpdateRecoveryUnix != 0:
		http.Error(w, "Finish the current turn and resolve any interrupted input before switching.", http.StatusConflict)
		return
	case protected || source.Goal != "":
		http.Error(w, "This chat has a goal or owns active Work. Finish or clear the goal before switching.", http.StatusConflict)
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
	if goal.Mode != "" || (goal.RequestedRevision != 0 && goal.State != "cleared") ||
		slices.ContainsFunc(goal.Receipts, func(receipt goalReceipt) bool {
			return receipt.Status == "dispatching" || receipt.Status == "requested"
		}) {
		http.Error(w, "Resolve the chat's goal before switching harnesses.", http.StatusConflict)
		return
	}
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
	if err != nil || len(history) == 0 {
		http.Error(w, "No completed conversation history is available for continuation.", http.StatusConflict)
		return
	}

	// If the browser closes mid-request, let the bounded handoff reach an
	// authoritative result. A retry must match the original native pointer.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 90*time.Second)
	defer cancel()
	if !s.eligibleNewChatHarness(ctx, req.Harness) {
		http.Error(w, "The destination harness is unavailable. Check AI Settings.", http.StatusUnprocessableEntity)
		return
	}
	scope, scopeErr := h.accountScope()
	if scopeErr != nil {
		http.Error(w, scopeErr.Error(), http.StatusInternalServerError)
		return
	}
	prepared, err := h.call(ctx, "prepare-continuation", map[string]any{
		"sessionId": id, "scope": scope, "harness": req.Harness, "cwd": source.ProjectPath,
		"sourceFolders": source.SourceFolders, "originToken": h.chatOriginToken(id),
		"history": history, "provider": req.Provider, "model": req.Model, "effort": req.Effort, "title": source.Title,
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
	}); err != nil {
		http.Error(w, "Couldn't detach the source harness. "+err.Error(), http.StatusConflict)
		return
	}

	h.mu.Lock()
	updated := *chat
	updated.PriorNativeSegments = append(slices.Clone(chat.PriorNativeSegments), sdkChatNativeSegment{
		Harness: source.Harness, NativeID: source.NativeID, Provider: source.Provider,
		Model: source.Model, Effort: source.Effort, EndedAt: time.Now().UTC(),
	})
	updated.Harness, updated.NativeID = req.Harness, target.NativeID
	updated.NativeOwned = true
	updated.Provider = map[string]string{"codex": "openai", "opencode": "configured", "claude": "anthropic"}[req.Harness]
	if req.Harness == "amplifier-unified" {
		updated.Provider = target.Provider
	}
	updated.Model, updated.Effort = target.Model, target.Effort
	updated.NativeContextThrough = through
	updated.ContinuationAttachment = target.ContinuationAttachment
	if err := h.saveLocked(&updated); err != nil {
		h.mu.Unlock()
		http.Error(w, "Couldn't save the switch. The source can be reopened.", http.StatusInternalServerError)
		return
	}
	*chat = updated
	h.notifyCatalogLocked(id)
	h.mu.Unlock()
	h.appendEvent(sdkEvent{SessionID: id, Type: "session.harness.changed",
		Raw: json.RawMessage(jsonString(map[string]string{"harness": updated.Harness, "nativeId": updated.NativeID,
			"provider": updated.Provider, "model": updated.Model, "effort": updated.Effort}))})
	writeSDKJSON(w, http.StatusOK, updated)
}

func sdkContinuationPair(source, target string) bool {
	return source != target && sdkContinuationHarness(source) && sdkContinuationHarness(target)
}

func sdkContinuationHarness(harness string) bool {
	return harness == "codex" || harness == "opencode" || harness == "claude" || harness == "amplifier-unified"
}
