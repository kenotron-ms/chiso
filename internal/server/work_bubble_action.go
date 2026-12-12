package server

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

// Only request receipts live on the server. Selection remains in the existing
// authenticated browser store. Pending receipts are never queued or replayed.
type workBubbleAction struct {
	ClientRef string `json:"clientRef"`
	SessionID string `json:"sessionId"`
	WorkID    string `json:"workId"`
	Watched   *bool  `json:"watched"`
	WindowID  string `json:"windowId,omitempty"`
}
type workBubbleResult struct {
	Status  string `json:"status"`
	Reason  string `json:"reason,omitempty"`
	WorkID  string `json:"workId,omitempty"`
	Watched *bool  `json:"watched,omitempty"`
}
type workBubbleReceipt struct {
	Request workBubbleAction `json:"request"`
	Result  workBubbleResult `json:"result"`
}
type browserWorkActions struct {
	mu      sync.Mutex
	pending map[string]chan workBubbleResult
}

func (c *Client) handleWorkBubbleFrame(data []byte) bool {
	var frame struct {
		Type      string           `json:"type"`
		RequestID string           `json:"requestId"`
		Result    workBubbleResult `json:"result"`
	}
	if json.Unmarshal(data, &frame) != nil || frame.Type != "work-bubble-result" {
		return false
	}
	if !c.appOnly {
		return true
	}
	c.workActions.mu.Lock()
	defer c.workActions.mu.Unlock()
	if ch := c.workActions.pending[frame.RequestID]; ch != nil {
		select {
		case ch <- frame.Result:
		default:
		}
	}
	return true
}
func (s *Server) handleWorkBubbleAction(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Header.Get("X-Chiso-Remote-Chat") != "" {
		writeSDKJSON(w, 200, workBubbleResult{Status: "unsupported", Reason: "Watch actions must be called on the browser's local server/account."})
		return
	}
	var req workBubbleAction
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || req.ClientRef == "" || len(req.ClientRef) > 160 || req.WorkID == "" || req.Watched == nil {
		http.Error(w, "clientRef, workId and watched are required", 400)
		return
	}
	h := s.sdkChats
	h.mu.Lock()
	origin := h.originTokenChats[r.Header.Get("X-Chiso-Origin")]
	if origin != "" {
		if req.SessionID != "" && req.SessionID != origin {
			h.mu.Unlock()
			http.Error(w, "watch action must belong to the caller chat", 403)
			return
		}
		req.SessionID = origin
	}
	chat := h.chats[req.SessionID]
	if chat == nil || chat.Archived {
		h.mu.Unlock()
		http.Error(w, "an available caller chat is required", 400)
		return
	}
	project := chat.WorkspaceID
	var id string
	item, resolveErr := h.resolveWorkReferenceLocked(req.WorkID)
	if resolveErr == nil {
		projects := h.workProjectIDsLocked(item)
		if (project == "" && len(projects) == 0) || (project != "" && slices.Contains(projects, project)) {
			id = item.ID
		}
	}
	h.mu.Unlock()
	if id == "" {
		writeSDKJSON(w, 200, workBubbleResult{Status: "unavailable", Reason: "Work is unavailable in the caller's project."})
		return
	}
	req.WorkID = id
	scope, err := h.accountScope()
	if err != nil {
		http.Error(w, "account scope unavailable", 503)
		return
	}
	// Serialize receipt creation and completion. This mutex never holds the chat
	// lock and cannot block terminal traffic, input, or Work execution.
	s.workBubbleActionMu.Lock()
	defer s.workBubbleActionMu.Unlock()
	key := sha256.Sum256([]byte(req.SessionID + "\x00" + req.ClientRef))
	dir := filepath.Join(h.dir, "work-bubble-actions")
	path := filepath.Join(dir, fmt.Sprintf("%x.json", key))
	if data, err := os.ReadFile(path); err == nil {
		var prior workBubbleReceipt
		if json.Unmarshal(data, &prior) != nil {
			http.Error(w, "watch receipt unreadable; do not retry with a new key", 500)
			return
		}
		before, _ := json.Marshal(prior.Request)
		after, _ := json.Marshal(req)
		if string(before) != string(after) {
			http.Error(w, "clientRef already belongs to another request", 409)
			return
		}
		writeSDKJSON(w, 200, prior.Result)
		return
	} else if !os.IsNotExist(err) {
		http.Error(w, "cannot read watch receipt", 500)
		return
	}
	receipt := workBubbleReceipt{Request: req, Result: workBubbleResult{Status: "unavailable", Reason: "Application is unconfirmed. This receipt will not replay the action; inspect the browser selection before making a new request.", WorkID: id}}
	persist := func() error {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return err
		}
		data, _ := json.Marshal(receipt)
		if err := os.WriteFile(path+".tmp", data, 0600); err != nil {
			return err
		}
		return os.Rename(path+".tmp", path)
	}
	if persist() != nil {
		http.Error(w, "cannot retain watch receipt", 500)
		return
	}
	s.hub.mu.RLock()
	clients := []*Client{}
	for c := range s.hub.clients {
		if c.appOnly {
			clients = append(clients, c)
		}
	}
	s.hub.mu.RUnlock()
	receipt.Result.Reason = "No matching browser is viewing the caller chat. Open it in a connected browser and make a new request."
	for _, c := range clients {
		c.diagnostics.mu.Lock()
		windowID := c.diagnostics.windowID
		c.diagnostics.mu.Unlock()
		if req.WindowID != "" && windowID != req.WindowID {
			continue
		}
		requestID := sdkID()
		ch := make(chan workBubbleResult, 1)
		c.workActions.mu.Lock()
		if c.workActions.pending == nil {
			c.workActions.pending = map[string]chan workBubbleResult{}
		}
		c.workActions.pending[requestID] = ch
		c.workActions.mu.Unlock()
		data, _ := json.Marshal(map[string]any{"type": "work-bubble-request", "requestId": requestID, "sessionId": req.SessionID, "projectId": project, "namespace": scope, "workId": id, "watched": *req.Watched, "expiresAt": time.Now().Add(17 * time.Second).UnixMilli()})
		sent := c.writeText(data) == nil
		result := workBubbleResult{Status: "unavailable", Reason: "Browser acknowledgement was lost; inspect the selection before making a new request.", WorkID: id}
		if sent {
			select {
			case result = <-ch:
			case <-time.After(18 * time.Second):
			}
		}
		c.workActions.mu.Lock()
		delete(c.workActions.pending, requestID)
		c.workActions.mu.Unlock()
		if !sent {
			continue
		}
		// Only an explicit scope mismatch permits trying another window. An uncertain
		// response must not apply to a second browser after the first may have acted.
		if result.Status == "scope-mismatch" {
			continue
		}
		if result.Status != "applied" || result.WorkID != id || result.Watched == nil || *result.Watched != *req.Watched {
			result = workBubbleResult{Status: "unavailable", Reason: result.Reason, WorkID: id}
		}
		receipt.Result = result
		break
	}
	if persist() != nil {
		http.Error(w, "watch outcome could not be retained; inspect the browser before a new request", 500)
		return
	}
	writeSDKJSON(w, 200, receipt.Result)
}
