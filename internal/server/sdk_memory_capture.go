package server

import (
	"bufio"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/kenotron-ms/muxterm/internal/projectmemory"
)

// The journal and Work records are the durable queue. A single worker reads
// them outside the chat lock, including after a server restart.
func (h *sdkChatHost) runMemoryCapture() {
	defer h.goalDispatch.wg.Done()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	checkpoints := make(map[string]memoryJournalCheckpoint)
	for {
		h.captureMemoryPass(checkpoints)
		select {
		case <-h.goalDispatch.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

type memoryJournalCheckpoint struct {
	info   os.FileInfo
	offset int64
}

func (h *sdkChatHost) captureMemoryPass(checkpoints map[string]memoryJournalCheckpoint) {
	h.mu.Lock()
	var chatIDs []string
	var work []*sdkWorkItem
	for id, chat := range h.chats {
		if !chat.MemoryExcluded && h.memoryPolicies[chat.WorkspaceID].Enabled {
			chatIDs = append(chatIDs, id)
		}
	}
	for _, item := range h.workItems {
		if stamp := item.MemoryCapture; stamp != nil && h.memoryPolicies[stamp.ProjectID].Enabled {
			work = append(work, item)
		}
	}
	h.mu.Unlock()
	for _, id := range chatIDs {
		if h.goalDispatch.ctx.Err() != nil {
			return
		}
		checkpoints[id] = h.captureMemoryChat(id, checkpoints[id])
	}
	for _, item := range work {
		if h.goalDispatch.ctx.Err() != nil {
			return
		}
		for _, update := range item.Updates {
			if update.ID != item.MemoryCapture.SourceID {
				continue
			}
			evidence := strings.Join(append([]string{update.Outcome}, update.Evidence...), "\n")
			h.publishCapturedMemory(item.MemoryCapture, projectmemory.CaptureSource{
				Kind: "work", ID: item.ID, CompletionID: update.ID,
				Evidence: map[string]string{update.ID: evidence},
			})
			break
		}
	}
}

func (h *sdkChatHost) captureMemoryChat(id string, checkpoint memoryJournalCheckpoint) memoryJournalCheckpoint {
	file, err := os.Open(filepath.Join(h.dir, id+".ndjson"))
	if err != nil {
		return checkpoint
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return checkpoint
	}
	if checkpoint.info == nil || !os.SameFile(checkpoint.info, info) || info.Size() < checkpoint.offset {
		checkpoint = memoryJournalCheckpoint{info: info}
	}
	if info.Size() == checkpoint.offset {
		return checkpoint
	}
	if _, err := file.Seek(checkpoint.offset, 0); err != nil {
		return checkpoint
	}
	offset := checkpoint.offset
	retry := false
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64<<10), 16<<20)
	evidence := make(map[string]string)
	evidenceEvents := make(map[string][]string)
	seenEvents := make(map[string]bool)
	var currentItem, evidenceID string
	var size int
	var oversized bool
	for scanner.Scan() {
		offset += int64(len(scanner.Bytes()) + 1)
		if offset > info.Size() {
			break // An append raced the snapshot, or the final line is incomplete.
		}
		if h.goalDispatch.ctx.Err() != nil {
			return checkpoint
		}
		var event sdkEvent
		if json.Unmarshal(scanner.Bytes(), &event) != nil || event.SessionID != id || event.ContinuationContext {
			continue
		}
		switch event.Type {
		case "assistant.delta":
			if event.Text == "" || event.ID == "" || seenEvents[event.ID] {
				continue
			}
			if size+len(event.Text) > 64<<10 || len(seenEvents) >= 512 {
				oversized = true
				continue
			}
			if evidenceID == "" || currentItem != event.ItemID {
				currentItem, evidenceID = event.ItemID, event.ID
			}
			seenEvents[event.ID] = true
			evidence[evidenceID] += event.Text
			evidenceEvents[evidenceID] = append(evidenceEvents[evidenceID], event.ID)
			size += len(event.Text)
		case "turn.completed":
			if stamp := event.MemoryCapture; stamp != nil && stamp.SourceID == event.ID && !event.Failed && !oversized {
				completion := event.GenerationID
				if completion == "" {
					completion = event.ID
				}
				if !h.publishCapturedMemory(stamp, projectmemory.CaptureSource{
					Kind: "chat", ID: id, CompletionID: completion, Evidence: evidence, EvidenceEvents: evidenceEvents,
				}) {
					retry = true
				}
			}
			fallthrough
		case "turn.started", "turn.cancelled", "error", "session.uncertain", "assistant.interim", "tool.started":
			clear(evidence)
			clear(evidenceEvents)
			clear(seenEvents)
			currentItem, evidenceID = "", ""
			size, oversized = 0, false
			if !retry && event.Type != "tool.started" && event.Type != "assistant.interim" {
				checkpoint.offset = offset
			}
		}
	}
	if err := scanner.Err(); err != nil {
		log.Printf("read capture journal %s: %v", id, err)
	}
	return checkpoint
}

func (h *sdkChatHost) publishCapturedMemory(stamp *sdkMemoryCapture, source projectmemory.CaptureSource) bool {
	store := h.memoryStore()
	settings, err := store.ReadCaptureSettings(stamp.ProjectID, stamp.LensRevision)
	if err != nil {
		return false
	}
	if !settings.Enabled {
		return true
	}
	source.LensRevision = stamp.LensRevision
	pageType, excerpts := settings.Select(source)
	if len(excerpts) == 0 {
		return true
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	policy := h.memoryPolicies[stamp.ProjectID]
	if h.projects[stamp.ProjectID] == nil || !policy.Enabled || stamp.LensRevision < policy.EnabledSince {
		return true
	}
	switch source.Kind {
	case "chat":
		_, source.JobOutput = h.memoryJobChats.Load(source.ID)
		chat := h.chats[source.ID]
		if chat == nil || !chatAllowsMemory(chat, stamp) {
			return true
		}
	case "work":
		item := h.workItems[source.ID]
		if item == nil || item.Status != "done" || item.MemoryCapture == nil || *item.MemoryCapture != *stamp ||
			len(item.ProjectIDs) != 1 || item.ProjectIDs[0] != stamp.ProjectID {
			return true
		}
		_, jobOwner := h.memoryJobChats.Load(item.OwnerSessionID)
		_, jobCreator := h.memoryJobChats.Load(item.CreatedBy.SessionID)
		source.JobOutput = jobOwner || jobCreator
		if owner := h.chats[item.OwnerSessionID]; owner != nil && !chatAllowsMemory(owner, stamp) {
			return true
		}
	}
	if _, err := store.SaveCapture(stamp.ProjectID, source, pageType, "Captured "+pageType, excerpts); err != nil {
		log.Printf("publish %s memory %s: %v", source.Kind, source.ID, err)
		return false
	}
	return true
}

func chatAllowsMemory(chat *sdkChat, stamp *sdkMemoryCapture) bool {
	return !chat.MemoryExcluded && chat.WorkspaceID == stamp.ProjectID &&
		(chat.MemoryChangedAt == nil || !stamp.AdmittedAt.Before(*chat.MemoryChangedAt))
}
