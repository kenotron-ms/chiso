package server

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// Requests are transient and target one authenticated live connection. Diagnostic
// records are never journaled or broadcast; only an explicit requester gets them.
type browserDiagnosticState struct {
	mu       sync.Mutex
	windowID string
	pending  map[string]chan json.RawMessage
}

func (c *Client) handleDiagnosticFrame(data []byte) bool {
	var frame struct {
		Type      string          `json:"type"`
		WindowID  string          `json:"windowId"`
		RequestID string          `json:"requestId"`
		Result    json.RawMessage `json:"result"`
	}
	if json.Unmarshal(data, &frame) != nil || (frame.Type != "diagnostics-register" && frame.Type != "diagnostics-result") {
		return false
	}
	if !c.appOnly {
		return true
	}
	c.diagnostics.mu.Lock()
	defer c.diagnostics.mu.Unlock()
	if frame.Type == "diagnostics-register" {
		if len(frame.WindowID) == 36 {
			c.diagnostics.windowID = frame.WindowID
		}
	} else if len(frame.Result) <= 140000 && json.Valid(frame.Result) {
		if ch := c.diagnostics.pending[frame.RequestID]; ch != nil {
			select {
			case ch <- frame.Result:
			default:
			}
		}
	}
	return true
}
func (s *Server) handleBrowserDiagnostics(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// Same-user local MCP and authenticated human browser only. Remote chat
	// credentials cannot inspect another machine's connected browser storage.
	if r.Header.Get("X-Chiso-Remote-Chat") != "" {
		http.Error(w, "browser diagnostics are local to the authenticated account", 403)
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
	if r.Method == http.MethodGet {
		windows := []map[string]string{}
		for _, c := range clients {
			c.diagnostics.mu.Lock()
			id := c.diagnostics.windowID
			c.diagnostics.mu.Unlock()
			if id != "" {
				windows = append(windows, map[string]string{"windowId": id})
			}
		}
		writeSDKJSON(w, 200, map[string]any{"windows": windows, "source": "authenticated connected browsers on this server", "status": "available"})
		return
	}
	var req struct {
		WindowID  string `json:"windowId"`
		Action    string `json:"action"`
		Limit     int    `json:"limit"`
		Component string `json:"component"`
		After     string `json:"after"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || req.WindowID == "" || (req.Action != "inspect" && req.Action != "clear" && req.Action != "export") || req.Limit < 0 || req.Limit > 100 || len(req.Component) > 96 || len(req.After) > 64 {
		http.Error(w, "require explicit windowId, inspect/export/clear, limit 1–100", 400)
		return
	}
	var selected *Client
	for _, c := range clients {
		c.diagnostics.mu.Lock()
		id := c.diagnostics.windowID
		c.diagnostics.mu.Unlock()
		if id == req.WindowID {
			selected = c
			break
		}
	}
	if selected == nil {
		writeSDKJSON(w, 200, map[string]any{"status": "unavailable", "reason": "selected browser window is disconnected", "windowId": req.WindowID})
		return
	}
	id := sdkID()
	ch := make(chan json.RawMessage, 1)
	selected.diagnostics.mu.Lock()
	if selected.diagnostics.pending == nil {
		selected.diagnostics.pending = map[string]chan json.RawMessage{}
	}
	if len(selected.diagnostics.pending) >= 4 {
		selected.diagnostics.mu.Unlock()
		http.Error(w, "browser request limit reached", 429)
		return
	}
	selected.diagnostics.pending[id] = ch
	selected.diagnostics.mu.Unlock()
	defer func() {
		selected.diagnostics.mu.Lock()
		delete(selected.diagnostics.pending, id)
		selected.diagnostics.mu.Unlock()
	}()
	data, _ := json.Marshal(map[string]any{"type": "diagnostics-request", "requestId": id, "action": req.Action, "limit": req.Limit, "component": req.Component, "after": req.After, "windowId": req.WindowID})
	if selected.writeText(data) != nil {
		writeSDKJSON(w, 200, map[string]any{"status": "unavailable", "reason": "selected browser connection closed"})
		return
	}
	select {
	case result := <-ch:
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(result)
	case <-time.After(8 * time.Second):
		writeSDKJSON(w, 200, map[string]any{"status": "unavailable", "reason": "selected browser did not respond before timeout", "windowId": req.WindowID})
	case <-r.Context().Done():
		return
	}
}
