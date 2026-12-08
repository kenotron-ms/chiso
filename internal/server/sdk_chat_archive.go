package server

import (
	"context"
	"encoding/json"
	"log"
	"slices"
	"time"
)

const archivedByUser = "Chat archived by user"

// The caller holds the Work admission lock. Runtime cancellation is serialized
// separately with adapter operations so a pending startup cannot delay Archive.
func (h *sdkChatHost) archiveChat(id string, pinned *bool) (sdkChat, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.archiveChatLocked(id, pinned)
}

// Caller holds h.mu and the Work admission lock.
func (h *sdkChatHost) archiveChatLocked(id string, pinned *bool) (sdkChat, error) {
	c := h.chats[id]
	if !c.Archived {
		previous := *c
		c.Archived = true
		c.State = "ready"
		c.TurnStartedAt = time.Time{}
		c.UpdateRecoveryUnix = 0
		c.UpdateRecoveryGoal = false
		c.ArchivedAt = time.Now().UTC()
		c.ArchiveCancellation = ""
		c.LastActivity = archivedByUser
		c.UpdatedAt = c.ArchivedAt
		if pinned != nil {
			c.Pinned = *pinned
		}
		unifiedConnected := c.Harness == "amplifier-unified" && c.NativeID != ""
		resident := (c.Harness == "amplifier" && h.ampSup != nil) || (c.Harness != "amplifier" && h.running)
		if resident || unifiedConnected || previous.State == "working" || previous.State == "starting" || previous.State == "uncertain" {
			c.ArchiveCancellation = "unconfirmed"
		}
		if err := h.saveLocked(c); err != nil {
			*c = previous
			return sdkChat{}, err
		}
		delete(h.workInterrupted, id)
		h.forgetChatOriginLocked(id)
		h.notifyChatSnapshotLocked(c)
		if resident || unifiedConnected || previous.State == "starting" {
			go h.stopArchivedChat(id, c.ArchivedAt)
		}
	}
	if err := h.finishArchivedWorkLocked(c); err != nil {
		return sdkChat{}, err
	}
	return *c, nil
}

func (h *sdkChatHost) finishArchivedWorkLocked(c *sdkChat) error {
	if !c.Archived || c.ArchivedAt.IsZero() {
		return nil
	}
	for _, item := range h.workItems {
		if item.OwnerSessionID != c.ID || item.Status == "done" || item.Status == "cancelled" {
			continue
		}
		updated := *item
		updated.ArchiveState = &sdkWorkArchiveState{Status: item.Status, Outcome: item.Outcome, NextAction: item.NextAction, BlockedReason: item.BlockedReason, NeedsHuman: item.NeedsHuman}
		updated.Status = "cancelled"
		updated.Outcome = archivedByUser
		updated.NextAction, updated.BlockedReason = "", ""
		updated.NeedsHuman = false
		updated.Revision++
		updated.UpdatedAt = time.Now().UTC()
		update := sdkWorkUpdate{
			ID: sdkID(), ClientRef: "archive:" + c.ID, At: updated.UpdatedAt,
			Actor: sdkWorkActor{Kind: "human"}, Summary: archivedByUser,
			Text:   "Unfinished Work was cancelled when its owner chat was archived.",
			Status: updated.Status, Outcome: updated.Outcome, LinkedSessionID: c.ID,
		}
		updated.Updates = append(slices.Clone(item.Updates), update)
		if err := h.saveWorkLocked(&updated); err != nil {
			return err
		}
	}
	return nil
}

func (h *sdkChatHost) stopArchivedChat(id string, archivedAt time.Time) {
	adapter := h.adapterLock(id)
	adapter.Lock()
	defer adapter.Unlock()
	h.mu.Lock()
	c := h.chats[id]
	archived := c != nil && c.Archived && c.ArchivedAt.Equal(archivedAt)
	var harness, nativeID string
	if archived {
		harness, nativeID = c.Harness, c.NativeID
	}
	h.mu.Unlock()
	if !archived {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if harness == "amplifier-unified" {
		result, err := h.callSDK(ctx, "archive-unified-turn", map[string]any{"sessionId": id, "nativeId": nativeID}, true)
		if err != nil {
			log.Printf("archive chat %s: Unified stop: %v", id, err)
		} else {
			var receipt struct{ Status string }
			if json.Unmarshal(result, &receipt) == nil && (receipt.Status == "confirmed" || receipt.Status == "no-active-turn") {
				h.recordArchiveCancellation(id, archivedAt, receipt.Status)
			}
		}
	} else if _, err := h.callSDK(ctx, "interrupt", map[string]any{"sessionId": id}, true); err != nil {
		log.Printf("archive chat %s: interrupt: %v", id, err)
		if err.Error() == "No active turn to stop" || err.Error() == "No active Amplifier turn to stop" || err.Error() == "Session is not resident; resume it first" {
			h.recordArchiveCancellation(id, archivedAt, "no-active-turn")
		}
	}
	if _, err := h.callSDK(ctx, "close", map[string]any{"sessionId": id}, true); err != nil {
		log.Printf("archive chat %s: close: %v", id, err)
	}
}

// A snapshot signal shares the stream's wake-up channel with journal events.
// It updates connected views without adding a synthetic turn to history.
func (h *sdkChatHost) notifyChatSnapshotLocked(c *sdkChat) {
	h.notifyCatalogLocked(c.ID)
	for stream := range h.streams[c.ID] {
		select {
		case stream <- sdkEvent{Type: "snapshot"}:
		default:
			close(stream)
			delete(h.streams[c.ID], stream)
		}
	}
}

func (h *sdkChatHost) clearStaleChatActivity(id string, turnStartedAt time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.chats[id]
	if c == nil || c.Archived || c.State != "working" || !c.TurnStartedAt.Equal(turnStartedAt) {
		return
	}
	previous := *c
	c.State = "ready"
	c.TurnStartedAt = time.Time{}
	c.LastActivity = "No active turn"
	if err := h.saveLocked(c); err != nil {
		*c = previous
		log.Printf("clear stale chat activity %s: %v", id, err)
		return
	}
	h.notifyChatSnapshotLocked(c)
}

func (h *sdkChatHost) recordArchiveCancellation(id string, at time.Time, status string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.chats[id]
	if c == nil || !c.Archived || !c.ArchivedAt.Equal(at) || c.ArchiveCancellation != "unconfirmed" {
		return
	}
	c.ArchiveCancellation = status
	if err := h.saveLocked(c); err != nil {
		c.ArchiveCancellation = "unconfirmed"
		log.Printf("archive chat %s: save cancellation receipt: %v", id, err)
		return
	}
	h.notifyChatSnapshotLocked(c)
}
