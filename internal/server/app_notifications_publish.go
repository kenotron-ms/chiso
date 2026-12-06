package server

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

type notificationOrigin struct {
	ChatID      string `json:"chatId"`
	ChatTitle   string `json:"chatTitle"`
	Harness     string `json:"harness"`
	ProjectID   string `json:"projectId,omitempty"`
	ProjectName string `json:"projectName,omitempty"`
	Machine     string `json:"machine"`
}
type notificationPublishRequest struct {
	ClientRef string `json:"clientRef"`
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	Severity  string `json:"severity"`
	WorkID    string `json:"workId"`
	ChatID    string `json:"chatId"`
}

func validNotificationText(value string, limit int, required bool) bool {
	return len(value) <= limit && (!required || strings.TrimSpace(value) != "") && !strings.ContainsFunc(value, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' })
}

// A notification stays on its caller's server. Connected browser clients poll
// that journal with the existing machine-qualified cursor and action routing.
func (s *Server) handleSendNotification(w http.ResponseWriter, r *http.Request) {
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	chat := h.chats[h.originTokenChats[r.Header.Get("X-Chiso-Origin")]]
	if !s.agentChatRequest(r) || chat == nil || chat.Archived || !chat.ArchivedAt.IsZero() {
		http.Error(w, "authenticated originating chat capability required", http.StatusForbidden)
		return
	}
	var req notificationPublishRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || decoder.Decode(new(any)) != io.EOF ||
		!validNotificationText(req.WorkID, 256, false) || !validNotificationText(req.ChatID, 256, false) ||
		!validNotificationText(req.ClientRef, 256, true) || !validNotificationText(req.Title, 160, true) || !validNotificationText(req.Detail, 4096, false) ||
		(req.Severity != "info" && req.Severity != "success" && req.Severity != "warning" && req.Severity != "error") ||
		(req.WorkID != "" && req.ChatID != "") {
		http.Error(w, "require clientRef (1–256 bytes), title (1–160), detail (0–4096), valid severity and at most one Work/chat action", 400)
		return
	}
	payload, _ := json.Marshal(req)
	digest := sha256.Sum256(payload)
	key := sha256.Sum256([]byte(chat.ID + "\x00" + req.ClientRef))
	id := "agent:" + hex.EncodeToString(key[:])
	path := filepath.Join(h.dir, "notifications.jsonl")
	f, err := os.Open(path)
	if err != nil && !os.IsNotExist(err) {
		http.Error(w, "could not read notification receipts", 500)
		return
	}
	if f != nil {
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 4096), 4*1024*1024)
		var prior *appNotification
		for scanner.Scan() {
			var n appNotification
			if json.Unmarshal(scanner.Bytes(), &n) == nil && n.ID == id {
				prior = &n
			}
		}
		scanErr := scanner.Err()
		_ = f.Close()
		if scanErr != nil {
			http.Error(w, "could not read notification receipts", 500)
			return
		}
		if prior != nil {
			if prior.PayloadHash != hex.EncodeToString(digest[:]) {
				http.Error(w, "client_ref already used for different notification content", 409)
				return
			}
			writeSDKJSON(w, 200, map[string]any{"notificationId": id, "status": "persisted", "duplicate": true, "notification": prior})
			return
		}
	}
	if req.WorkID != "" {
		item, err := h.resolveWorkReferenceLocked(req.WorkID)
		if err != nil || item == nil {
			http.Error(w, "unknown or ambiguous Work action", 400)
			return
		}
		req.WorkID = item.ID
	}
	if req.ChatID != "" && (h.chats[req.ChatID] == nil || h.chats[req.ChatID].Archived || !h.chats[req.ChatID].ArchivedAt.IsZero()) {
		http.Error(w, "unknown or archived chat action", 400)
		return
	}
	machine, _ := os.Hostname()
	origin := &notificationOrigin{ChatID: chat.ID, ChatTitle: chat.Title, Harness: chat.Harness, ProjectID: chat.WorkspaceID, Machine: machine}
	if p := h.projects[chat.WorkspaceID]; p != nil {
		origin.ProjectName = p.Name
	}
	n := appNotification{ID: id, Type: "agent.notification", Severity: req.Severity, Title: req.Title, Detail: req.Detail, WorkID: req.WorkID, SessionID: req.ChatID, At: time.Now().UTC(), Origin: origin, PayloadHash: hex.EncodeToString(digest[:])}
	data, _ := json.Marshal(n)
	out, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err == nil {
		_, err = out.Write(append(data, '\n'))
		if err == nil {
			err = out.Sync()
		}
		closeErr := out.Close()
		if err == nil {
			err = closeErr
		}
	}
	if err != nil {
		http.Error(w, "notification persistence acknowledgement failed; retry with the same client_ref", 500)
		return
	}
	writeSDKJSON(w, 200, map[string]any{"notificationId": id, "status": "persisted", "duplicate": false, "notification": n})
}
