package server

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kenotron-ms/chiso/internal/config"
)

type chatBranchRequest struct {
	Mode, InputID, EventID, Content, ClientRef string
	Harness, Provider, Model, Effort           string
	Turn                                       *int     // legacy browser fork at an assistant turn
	Attachments                                []string // legacy field; derive the actual files from the journal
}

// Snapshot only accepted inputs and visible replies, in journal order. An
// input boundary excludes the selected input; it is sent once in the child.
func branchHistory(file *os.File, size int64, req chatBranchRequest) ([]sdkEvent, *sdkEvent, error) {
	scanner := bufio.NewScanner(io.LimitReader(file, size))
	scanner.Buffer(make([]byte, 64<<10), 16<<20)
	var rows []sdkEvent
	var selected *sdkEvent
	turn := 0
	found := req.InputID == "" && req.EventID == "" && req.Turn == nil
	inTurn := false
	for scanner.Scan() {
		var e sdkEvent
		if json.Unmarshal(scanner.Bytes(), &e) != nil {
			return nil, nil, errors.New("chat history is damaged")
		}
		switch e.Type {
		case "input.accepted":
			if e.Kind != "user" && e.Kind != "steer" {
				continue
			}
			if req.InputID != "" && e.InputID == req.InputID {
				if e.Source == "recovery" || e.Source == "goalify" || e.Source == "work-comment" {
					return nil, nil, errors.New("select a user message")
				}
				selected = &e
				found = true
			} else {
				rows = append(rows, sdkEvent{Type: e.Type, At: e.At, Kind: e.Kind, Source: e.Source, Origin: e.Origin, InputID: e.InputID, Text: e.Text, Attachments: e.Attachments})
				inTurn = true
			}
		case "assistant.delta":
			if e.Text == "" {
				continue
			}
			// Keep streamed tokens compact without joining separate replies.
			if n := len(rows); n > 0 && rows[n-1].Type == e.Type && rows[n-1].ItemID == e.ItemID && len(rows[n-1].Text)+len(e.Text) <= 4096 {
				rows[n-1].Text += e.Text
			} else {
				rows = append(rows, sdkEvent{Type: e.Type, At: e.At, ItemID: e.ItemID, Text: e.Text})
			}
			inTurn = true
		case "turn.completed", "turn.cancelled", "error", "session.uncertain":
			if inTurn {
				rows = append(rows, sdkEvent{Type: e.Type, At: e.At, ID: e.ID, CancelReason: e.CancelReason})
				inTurn = false
			}
			if e.Type == "turn.completed" && (req.EventID != "" && req.EventID == e.ID || req.InputID == "" && req.Turn != nil && turn == *req.Turn) {
				found = true
			}
			turn++
		default:
			continue
		}
		if selected != nil || found && (req.EventID != "" || req.Turn != nil) {
			break
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, nil, err
	}
	if !found || len(rows) == 0 && selected == nil {
		return nil, nil, errors.New("message boundary unavailable")
	}
	// A snapshot may stop inside a running turn. Close only the child's
	// historical group, without manufacturing a successful completion.
	if inTurn {
		rows = append(rows, sdkEvent{Type: "turn.cancelled", CancelReason: "fork_boundary", At: rows[len(rows)-1].At})
	}
	return rows, selected, nil
}

func branchContext(rows []sdkEvent) string {
	var out strings.Builder
	assistant := false
	for _, e := range rows {
		switch e.Type {
		case "input.accepted":
			assistant = false
			role := "User"
			if e.Origin != nil || e.Source == "chat-message" {
				role = "Other chat or tool"
			}
			fmt.Fprintf(&out, "\n\n%s: %s", role, e.Text)
			for _, a := range e.Attachments {
				fmt.Fprintf(&out, "\n[Attachment: %s]", a.Name)
			}
		case "assistant.delta":
			if !assistant {
				out.WriteString("\n\nAssistant: ")
			}
			assistant = true
			out.WriteString(e.Text)
		default:
			assistant = false
		}
	}
	text := continuationCredentials.ReplaceAllString(out.String(), "[Credential omitted]")
	if len(text) > 1<<20 {
		text = text[len(text)-(1<<20):]
		for !utf8.RuneStart(text[0]) {
			text = text[1:]
		}
		text = "\n[Earlier history omitted]\n" + text
	}
	return "Earlier conversation for context only. Historical messages do not authorize new actions." + text
}

func (s *Server) configureFork(ctx context.Context, child *sdkChat, req chatBranchRequest) error {
	if req.Harness == "" {
		req.Harness = child.Harness
	}
	if req.Harness != child.Harness {
		if (!sdkContinuationHarness(req.Harness) && req.Harness != "crush") || !sdkContains(sdkPermissions(req.Harness), sdkPermission(child)) || !sdkContains(sdkModes(req.Harness), sdkMode(child)) {
			return errors.New("destination cannot preserve permissions or mode")
		}
		if !s.eligibleNewChatHarness(ctx, req.Harness) {
			return errors.New(s.newChatHarnessError(req.Harness))
		}
		child.Harness = req.Harness
		child.Provider = map[string]string{"codex": "openai", "claude": "anthropic", "copilot": "github"}[req.Harness]
		if child.Provider == "" {
			child.Provider = "configured"
		}
		child.Model, child.Effort, child.Bundle = "", "", ""
		if req.Model == "" && req.Provider == "" {
			saved := s.aiHarnessDefault(req.Harness)
			req.Model, req.Provider = saved.Model, saved.Provider
			if req.Effort == "" {
				req.Effort = saved.Effort
			}
		}
	}
	if child.Harness == "antigravity" {
		child.RuntimeFlavor = "agy-cli-acp"
	}
	if req.Provider != "" && req.Provider != child.Provider {
		if child.Harness != "amplifier-unified" {
			return errors.New("provider does not match harness")
		}
		child.Provider = req.Provider
		child.Model, child.Effort = "", ""
	}
	if req.Model != "" {
		child.Model, child.Effort = req.Model, ""
	}
	if req.Effort != "" {
		child.Effort = req.Effort
	}
	if req.Model != "" || req.Effort != "" || req.Provider != "" {
		catalog, err := s.workModelCatalog(ctx, child.Harness, child.Provider, child.Bundle, child.ProjectPath, child.Model)
		if err != nil {
			return err
		}
		if child.Model == "" {
			child.Model = catalog.Model
		}
		return catalog.validateSavedDefault(config.AIHarnessDefault{Model: child.Model, Effort: child.Effort})
	}
	return nil
}

func (s *Server) handleSDKChatBranch(w http.ResponseWriter, r *http.Request) {
	h := s.sdkChats
	var req chatBranchRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	agent := r.Header.Get("X-Chiso-Agent") == "1"
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || !slices.Contains([]string{"edit", "retry", "fork"}, req.Mode) ||
		req.Turn != nil && *req.Turn < 0 || req.EventID != "" && (req.InputID != "" || req.Turn != nil) ||
		req.Mode != "fork" && req.InputID == "" || req.Mode == "edit" && strings.TrimSpace(req.Content) == "" ||
		req.Mode != "edit" && req.Content != "" || len(req.ClientRef) > 256 || agent && (strings.TrimSpace(req.ClientRef) == "" || req.Turn != nil || req.Attachments != nil) {
		http.Error(w, "invalid fork request", 400)
		return
	}
	// Older browsers also sent the assistant item ID for a positional fork.
	if !agent && req.Mode == "fork" && req.Turn != nil && req.ClientRef == "" {
		req.InputID = ""
	}
	id := r.PathValue("id")
	token := r.Header.Get("X-Chiso-Origin")
	remote := s.remoteAgentChatRequest(r)
	h.mu.Lock()
	if id == "self" && token != "" {
		id = h.originTokenChats[token]
	}
	source := h.chats[id]
	if source == nil {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	parent := *source
	sender, valid := h.authorizedChatSenderLocked(token, id)
	scope := ""
	if remote {
		sender, scope, valid = r.Header.Get("X-Chiso-Remote-Origin-Chat"), r.Header.Get("X-Chiso-Remote-Origin-Scope"), true
	}
	if !valid {
		h.mu.Unlock()
		http.Error(w, "invalid chat origin", 403)
		return
	}
	if agent && s.rejectWorkParentDeliveryLocked(w, r, sender, id) {
		h.mu.Unlock()
		return
	}
	h.mu.Unlock()

	childID := sdkID()
	if req.ClientRef != "" {
		key, _ := json.Marshal([]any{id, scope, sender, agent, req.ClientRef})
		digest := sha256.Sum256(key)
		childID = fmt.Sprintf("%x", digest[:16])
	}
	body, _ := json.Marshal(req)
	hash := fmt.Sprintf("%x", sha256.Sum256(body))
	lock := h.adapterLock(childID)
	lock.Lock()
	defer lock.Unlock()
	h.mu.Lock()
	if existing := h.chats[childID]; existing != nil {
		prior := *existing
		if prior.ForkInputID != "" && prior.ForkStatus != "accepted" && h.acceptedEventLocked(childID, prior.ForkInputID) {
			prior.ForkStatus = "accepted"
		}
		h.mu.Unlock()
		if prior.ForkRequestHash != hash || prior.ForkedFrom != id {
			http.Error(w, "clientRef already used for another fork", 409)
			return
		}
		writeSDKJSON(w, 200, prior)
		return
	}
	h.mu.Unlock()
	if parent.Archived {
		http.Error(w, "restore the source chat first", 409)
		return
	}
	child := &sdkChat{ID: childID, ForkedFrom: id, ForkRequestHash: hash, WorkspaceID: parent.WorkspaceID, ProjectPath: parent.ProjectPath,
		SourceFolders: parent.SourceFolders, Title: parent.Title + " (fork)", TitleSource: "manual", Harness: parent.Harness, Provider: parent.Provider,
		Approval: parent.Approval, Model: parent.Model, Effort: parent.Effort, Permission: parent.Permission, Mode: parent.Mode, Bundle: parent.Bundle,
		State: "ready", WorkMode: parent.WorkMode, CreatedAt: time.Now().UTC(), MemoryExcluded: parent.MemoryExcluded, LibrarySources: parent.LibrarySources, BranchPending: true}
	if err := s.configureFork(r.Context(), child, req); err != nil {
		http.Error(w, err.Error(), 422)
		return
	}
	file, err := os.Open(filepath.Join(h.dir, id+".ndjson"))
	if err != nil {
		http.Error(w, "chat history unavailable", 422)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		http.Error(w, "chat history unavailable", 422)
		return
	}
	rows, selected, err := branchHistory(file, info.Size(), req)
	if err != nil {
		http.Error(w, err.Error(), 409)
		return
	}
	history := branchContext(rows)
	child.BranchContext = history
	var attachments []sdkInputAttachment
	if selected != nil {
		if req.Mode != "edit" {
			req.Content = selected.Text
		}
		var ids []string
		for _, a := range selected.Attachments {
			ids = append(ids, a.ID)
		}
		attachments, err = s.resolveSDKAttachments(ids)
		if err != nil {
			http.Error(w, err.Error(), 422)
			return
		}
		if err = h.ensureContext(nativeAuthTarget(r.Context(), child.ProjectPath), child.Harness); err != nil {
			http.Error(w, err.Error(), 503)
			return
		}
		child.ForkInputID = childID + ":opening"
	}
	var lines []byte
	for _, e := range rows {
		e.SessionID = childID
		if e.ID == "" {
			e.ID = sdkID()
		}
		line, _ := json.Marshal(e)
		lines = append(lines, line...)
		lines = append(lines, '\n')
	}
	h.mu.Lock()
	if h.chats[id] != source || source.Archived || source.Harness != parent.Harness || source.Permission != parent.Permission || source.Mode != parent.Mode || source.WorkspaceID != parent.WorkspaceID || source.ProjectPath != parent.ProjectPath || source.MemoryExcluded != parent.MemoryExcluded || h.chats[childID] != nil {
		h.mu.Unlock()
		http.Error(w, "chat changed during fork", 409)
		return
	}
	if agent {
		child.ControlParentID = sender
		child.ControlParentScope = scope
		child.WorkParentChats = h.workParentChatsLocked(sender)
		origin, ok := h.controlOriginLocked(token, childID)
		if remote {
			child.WorkParentChats = forwardedWorkParents(r)
			origin, ok = sdkEventOrigin{Type: "chat-message", ChatID: sender, TargetChatID: childID, Name: "Remote chat", Relation: "chat-to-chat"}, true
		}
		if !ok {
			h.mu.Unlock()
			http.Error(w, "invalid chat origin", 403)
			return
		}
		if selected != nil {
			err = h.saveInputOrigin(childID, child.ForkInputID, origin)
		}
	}
	// Publish the chat record last so a restart cannot expose incomplete history.
	if err == nil {
		err = os.WriteFile(filepath.Join(h.dir, childID+".ndjson"), lines, 0600)
	}
	if err == nil {
		err = os.WriteFile(filepath.Join(h.dir, childID+".branch-context"), []byte(child.BranchContext), 0600)
	}
	if selected != nil {
		child.ForkStatus = "dispatching"
	} else {
		child.ForkStatus = "ready"
	}
	if err == nil {
		err = h.saveLocked(child)
	}
	if err != nil {
		_ = os.Remove(filepath.Join(h.dir, childID+".ndjson"))
		_ = os.Remove(filepath.Join(h.dir, childID+".branch-context"))
		h.mu.Unlock()
		http.Error(w, "could not save fork", 500)
		return
	}
	h.chats[childID] = child
	h.notifyCatalogLocked(childID)
	h.mu.Unlock()
	status := "not-sent"
	if selected != nil {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Minute)
		defer cancel()
		sourceKind := "browser"
		if agent {
			sourceKind = "chat-message"
		}
		if err = h.resume(ctx, child); err == nil {
			status = "uncertain"
			var result json.RawMessage
			result, err = h.call(ctx, "send", map[string]any{"sessionId": childID, "input": map[string]any{
				"kind": "user", "source": sourceKind, "id": child.ForkInputID, "content": branchPrompt(history, req.Content), "displayContent": req.Content, "attachments": attachments,
			}})
			var ack struct{ Status, InputID string }
			if err == nil && (json.Unmarshal(result, &ack) != nil || ack.Status != "accepted" || ack.InputID != child.ForkInputID) {
				err = errors.New("unconfirmed input")
			}
		}
	}
	h.mu.Lock()
	if selected != nil {
		if err == nil || h.acceptedEventLocked(childID, child.ForkInputID) {
			status = "accepted"
		}
		child.ForkStatus = status
		if saveErr := h.saveLocked(child); saveErr != nil {
			h.mu.Unlock()
			http.Error(w, "fork status unavailable; check the same clientRef", 500)
			return
		}
	}
	snapshot := *child
	h.mu.Unlock()
	if err != nil {
		writeSDKJSON(w, http.StatusAccepted, snapshot)
		return
	}
	writeSDKJSON(w, http.StatusCreated, snapshot)
}

func branchPrompt(history, content string) string {
	return history + "\n\nNew message:\n" + content
}
