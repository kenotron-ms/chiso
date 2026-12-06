package server

import (
	"errors"
	"log"
	"os"
	"time"
)

// Persist the unresolved read incident on its owning chat so retries and server
// restarts retain one identity. A successful read quietly closes that incident.
type inboxCheckState struct {
	ID       string    `json:"id"`
	Attempts int       `json:"attempts"`
	At       time.Time `json:"at"`
}

func (h *sdkChatHost) recordInboxCheck(id string, readErr error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.chats[id]
	if c == nil {
		return
	}
	if readErr == nil {
		if c.InboxCheck == nil {
			return
		}
		incident := c.InboxCheck.ID
		c.InboxCheck = nil
		if err := h.saveLocked(c); err != nil {
			log.Printf("inbox check recovery persistence: %v", err)
			return
		}
		h.notifyApplicationLocked(appNotification{ID: incident + ":resolved", Type: "inbox.session-check", Severity: "info", Title: "Inbox check recovered", SessionID: id, ResolvesID: incident})
		return
	}
	if c.InboxCheck == nil {
		c.InboxCheck = &inboxCheckState{ID: "inbox-check:" + sdkID()}
	}
	c.InboxCheck.Attempts++
	c.InboxCheck.At = time.Now().UTC()
	if err := h.saveLocked(c); err != nil {
		log.Printf("inbox check persistence: %v", err)
	}
	reason := "The saved session Inbox could not be read. Check its storage and retry the Inbox read."
	if errors.Is(readErr, os.ErrPermission) {
		reason = "Access to the saved session Inbox was denied. Restore access, then retry the Inbox read."
	}
	// Raw file paths and malformed journal contents belong in local diagnostics,
	// never notification receipts that may be forwarded to another machine.
	log.Printf("session %s inbox read failed: %v", id, readErr)
	h.notifyApplicationLocked(appNotification{ID: c.InboxCheck.ID + ":" + c.InboxCheck.At.Format(time.RFC3339Nano), IncidentID: c.InboxCheck.ID, Type: "inbox.session-check", Severity: "error", Title: "Session Inbox check blocked", Detail: reason, SessionID: id, At: c.InboxCheck.At, LastAttempt: c.InboxCheck.At, Attempts: c.InboxCheck.Attempts})
}
