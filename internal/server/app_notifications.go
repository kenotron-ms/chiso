package server

import (
	"bufio"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// appNotification is the common durable receipt for background application
// producers. It deliberately carries stable object IDs, never a cached owner URL.
type appNotification struct {
	Origin           *notificationOrigin `json:"origin,omitempty"`
	PayloadHash      string              `json:"payloadHash,omitempty"`
	AttentionVersion int                 `json:"attentionVersion,omitempty"`
	Occurrences      int                 `json:"occurrences,omitempty"`
	Revision         int                 `json:"revision,omitempty"`
	Resolved         bool                `json:"resolved,omitempty"`
	SessionNames     map[string]string   `json:"sessionNames,omitempty"`
	SessionIDs       []string            `json:"sessionIds,omitempty"`
	ID               string              `json:"id"`
	Type             string              `json:"type"`
	Severity         string              `json:"severity"`
	Title            string              `json:"title"`
	Detail           string              `json:"detail,omitempty"`
	WorkID           string              `json:"workId,omitempty"`
	SessionID        string              `json:"sessionId,omitempty"`
	Repo             string              `json:"repo,omitempty"`
	At               time.Time           `json:"at"`
}

// Work IDs attached to generic errors or agent notices do not grant attention.
func workNotification(n appNotification) bool {
	return n.WorkID != "" && (n.Type == "work.state" || n.Type == "work.attention")
}

// Caller holds h.mu. Keep receipts outside chat logs so events from unselected
// chats and projects are delivered too. An append failure is observable in logs.
func (h *sdkChatHost) notifyApplicationLocked(n appNotification) {
	if !workNotification(n) {
		return
	}
	if h.notificationIDs == nil {
		h.notificationIDs = make(map[string]bool)
		if f, err := os.Open(filepath.Join(h.dir, "notifications.jsonl")); err == nil {
			scanner := bufio.NewScanner(f)
			scanner.Buffer(make([]byte, 4096), 4*1024*1024)
			for scanner.Scan() {
				var old appNotification
				if json.Unmarshal(scanner.Bytes(), &old) == nil {
					h.notificationIDs[old.ID] = true
					if old.Resolved {
						h.notificationIDs[old.ID+":resolved"] = true
					}
				}
			}
			_ = f.Close()
		}
	}
	key := n.ID
	if n.Resolved {
		if !h.notificationIDs[n.ID] {
			return // No attention was published for this incident.
		}
		key += ":resolved"
	}
	if h.notificationIDs[key] {
		return
	}
	if n.At.IsZero() {
		n.At = time.Now().UTC()
	}
	data, err := json.Marshal(n)
	if err == nil {
		var f *os.File
		f, err = os.OpenFile(filepath.Join(h.dir, "notifications.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err == nil {
			_, err = f.Write(append(data, '\n'))
			if closeErr := f.Close(); err == nil {
				err = closeErr
			}
		}
	}
	if err == nil {
		h.notificationIDs[key] = true
	}
	if err != nil {
		log.Printf("application notification %s: %v", n.ID, err)
	}
}

// Updates share the original identity. Clients preserve dismissal/presentation
// while replacing incident details, and remove resolved incidents entirely.
func (h *sdkChatHost) upsertApplicationNotificationLocked(n appNotification) {
	if !workNotification(n) {
		return
	}
	if n.At.IsZero() {
		n.At = time.Now().UTC()
	}
	data, err := json.Marshal(n)
	if err == nil {
		var f *os.File
		f, err = os.OpenFile(filepath.Join(h.dir, "notifications.jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err == nil {
			_, err = f.Write(append(data, '\n'))
			if closeErr := f.Close(); err == nil {
				err = closeErr
			}
		}
	}
	if err != nil {
		log.Printf("application incident %s: %v", n.ID, err)
	}
}

// Work history is immutable; attention is a projection of the reconciled
// dispatch. Match the original dispatcher status interval so an unrelated
// blocker (even on the same Work) keeps its own notification.
func resolvedWorkKickoffNotification(item *sdkWorkItem, n appNotification) bool {
	if item == nil || n.Type != "work.state" || !strings.HasSuffix(n.Title, " · blocked") {
		return false
	}
	var status *sdkWorkUpdate
	for i := range item.Updates {
		update := &item.Updates[i]
		if update.Status != "" && !update.At.After(n.At) {
			status = update
		}
	}
	if status == nil || status.Actor.Kind != "external-tool" || !strings.HasPrefix(status.ClientRef, "dispatch-outcome:") {
		return false
	}
	// A terminal Work decision also ends startup attention, without
	// claiming that the uncertain activation succeeded.
	if item.Status == "done" || item.Status == "cancelled" {
		return true
	}
	ref := strings.TrimPrefix(status.ClientRef, "dispatch-outcome:")
	for _, update := range item.Updates {
		if update.ClientRef == "dispatch-recovered:"+ref && update.Actor.Kind == "external-tool" && update.At.After(status.At) {
			return true
		}
	}
	return false
}

// The cursor counts durable journal records. Reconnects request the same cursor;
// stable IDs make repeat delivery harmless. Reads never acknowledge for another
// window, and the journal remains available independently of desktop permission.
func (s *Server) handleAppNotifications(w http.ResponseWriter, r *http.Request) {
	after, _ := strconv.Atoi(r.URL.Query().Get("after"))
	if after < 0 {
		after = 0
	}
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	events := []appNotification{}
	cursor := 0
	seenIncidents := map[string]bool{}
	f, err := os.Open(filepath.Join(h.dir, "notifications.jsonl"))
	if err != nil && !os.IsNotExist(err) {
		http.Error(w, "Could not read notification history", 500)
		return
	}
	if f != nil {
		defer f.Close()
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 4096), 4*1024*1024)
		for scanner.Scan() {
			cursor++
			var n appNotification
			if json.Unmarshal(scanner.Bytes(), &n) == nil {
				// Include resolved receipts even when a window consumed the old
				// notification before reconciliation (or a server restart).
				resolvedKickoff := resolvedWorkKickoffNotification(h.workItems[n.WorkID], n)
				if cursor <= after && !resolvedKickoff {
					continue
				}
				if resolvedKickoff {
					n.Resolved = true
				}
				if incident := h.recoveryIncidents[n.ID]; (n.Type == "chat.incident" || n.Type == "work.attention") && incident != nil {
					if seenIncidents[n.ID] {
						continue
					}
					current, ready := h.recoveryNotificationLocked(incident)
					if !ready {
						continue
					}
					seenIncidents[n.ID] = true
					n = current
				}
				if workNotification(n) {
					events = append(events, n)
				}
			}
			if len(events) >= 250 && cursor > after {
				break
			}
		}
		if err := scanner.Err(); err != nil {
			http.Error(w, "Could not read notification history", 500)
			return
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, 200, map[string]any{"events": events, "cursor": cursor})
}
