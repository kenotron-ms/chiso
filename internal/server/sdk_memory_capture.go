package server

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/projectmemory"
)

// The journal and Work records are the durable queue. A single worker reads
// them outside the chat lock, including after a server restart.
func (h *sdkChatHost) runMemoryCapture() {
	defer h.goalDispatch.wg.Done()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	checkpoints := make(map[string]memoryJournalCheckpoint)
	data, _ := os.ReadFile(filepath.Join(h.dir, "memory-cursors.json"))
	_ = json.Unmarshal(data, &checkpoints)
	for {
		h.captureMemoryPass(checkpoints)
		h.captureConnectedSources()
		if err := writeJobFile(filepath.Join(h.dir, "memory-cursors.json"), checkpoints); err != nil {
			log.Printf("save memory cursors: %v", err)
		}
		select {
		case <-h.goalDispatch.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

type memoryJournalCheckpoint struct {
	PreviousInputAt time.Time `json:"previousInputAt,omitempty"`
	InputAt         time.Time `json:"inputAt,omitempty"`
	info            os.FileInfo
	offset          int64
	Prefix          string            `json:"prefix,omitempty"`
	Offset          int64             `json:"offset"`
	Previous        map[string]string `json:"previous,omitempty"`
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
		if len(item.ProjectIDs) == 1 && h.memoryPolicies[item.ProjectIDs[0]].Enabled {
			copy := *item
			copy.Updates = append([]sdkWorkUpdate(nil), item.Updates...)
			work = append(work, &copy)
		}
	}
	h.mu.Unlock()
	sort.Strings(chatIDs)
	sort.Slice(work, func(i, j int) bool { return work[i].UpdatedAt.Before(work[j].UpdatedAt) })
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
			stamp := update.MemoryCapture
			if stamp == nil && item.MemoryCapture != nil && update.ID == item.MemoryCapture.SourceID {
				stamp = item.MemoryCapture
			}
			if stamp == nil {
				continue
			}
			recovery := ""
			if update.BlockedReason != nil {
				recovery += "\nBlocked reason: " + *update.BlockedReason
			}
			if update.NextAction != nil {
				recovery += "\nNext action: " + *update.NextAction
			}
			evidence := strings.Join([]string{item.Title, item.Brief, "Status: " + update.Status, update.Summary, update.Text, update.Progress, update.Outcome, strings.Join(update.Evidence, "\n"), recovery}, "\n")
			if !projectmemory.SafeEvidence(evidence) || len(evidence) > 64<<10 {
				continue
			}
			if !h.publishCapturedMemory(stamp, projectmemory.CaptureSource{Kind: "work", ID: item.ID, CompletionID: update.ID, Evidence: map[string]string{update.ID: evidence}, NewEvidenceIDs: []string{update.ID}}) {
				break
			}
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
	if checkpoint.info != nil && !os.SameFile(checkpoint.info, info) || info.Size() < checkpoint.Offset {
		checkpoint = memoryJournalCheckpoint{}
	}
	if checkpoint.Offset > 0 {
		prefix := make([]byte, min(checkpoint.Offset, 4096))
		_, err := file.ReadAt(prefix, 0)
		if err != nil && err != io.EOF || checkpoint.Prefix != fmt.Sprintf("%x", sha256.Sum256(prefix)) {
			checkpoint = memoryJournalCheckpoint{}
		}
	}
	checkpoint.info = info
	checkpoint.offset = checkpoint.Offset
	if info.Size() == checkpoint.offset {
		return checkpoint
	}
	h.mu.Lock()
	chat := h.chats[id]
	if chat == nil {
		h.mu.Unlock()
		return checkpoint
	}
	after, err := h.chatLearningBoundaryLocked(chat)
	if err != nil {
		h.mu.Unlock()
		return checkpoint
	}
	h.mu.Unlock()

	if _, err := file.Seek(checkpoint.offset, 0); err != nil {
		return checkpoint
	}
	offset := checkpoint.offset
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 64<<10), 16<<20)
	previous := checkpoint.Previous
	if checkpoint.PreviousInputAt.IsZero() || checkpoint.PreviousInputAt.Before(after) {
		previous = nil
	}
	evidence := newMemoryEvidenceBuffer(previous, after)
	admitted := !checkpoint.InputAt.IsZero() && !checkpoint.InputAt.Before(after)
	for scanner.Scan() {
		offset += int64(len(scanner.Bytes()) + 1)
		if offset > info.Size() {
			break // An append raced the snapshot, or the final line is incomplete.
		}
		if h.goalDispatch.ctx.Err() != nil {
			return checkpoint
		}
		var event sdkEvent
		if json.Unmarshal(scanner.Bytes(), &event) != nil || event.SessionID != id || event.ContinuationContext || event.At.Before(after) {
			continue
		}
		if event.Type == "input.accepted" {
			checkpoint.InputAt = event.At
			admitted = true
		}
		switch event.Type {
		case "input.accepted", "assistant.delta", "tool.started", "tool.completed":
			if admitted {
				evidence.add(event)
			}
		case "turn.completed", "turn.cancelled", "error", "session.uncertain":
			evidence.add(event)
			source := evidence.safeSource(id, event.GenerationID)
			source.InputAt = checkpoint.InputAt
			source.ContextAfter = after
			if source.CompletionID == "" {
				source.CompletionID = event.ID
			}
			if stamp := event.MemoryCapture; stamp != nil && stamp.SourceID == event.ID && admitted {
				if !h.publishCapturedMemory(stamp, source) {
					return checkpoint
				}
			}
			checkpoint.offset, checkpoint.Offset = offset, offset
			prefix := make([]byte, min(offset, 4096))
			if _, err := file.ReadAt(prefix, 0); err == nil {
				checkpoint.Prefix = fmt.Sprintf("%x", sha256.Sum256(prefix))
			}
			checkpoint.Previous = nil
			checkpoint.PreviousInputAt = time.Time{}
			if admitted {
				checkpoint.PreviousInputAt = checkpoint.InputAt
				checkpoint.Previous = evidence.previous()
			}
			evidence = newMemoryEvidenceBuffer(checkpoint.Previous, after)
		}
	}
	if err := scanner.Err(); err != nil {
		log.Printf("read capture journal %s: %v", id, err)
	}
	return checkpoint
}

func (h *sdkChatHost) publishCapturedMemory(stamp *sdkMemoryCapture, source projectmemory.CaptureSource) bool {
	store := h.memoryStore()
	heads, err := store.Heads(stamp.ProjectID)
	if err != nil {
		return false
	}
	learned, err := store.Connection(stamp.ProjectID, projectmemory.LearnedBundle)
	if err != nil {
		return false
	}
	if learned == nil || !learned.Disconnected {
		heads[projectmemory.LearnedBundle] = 0
	}
	complete := true
	if source.Kind == "chat" {
		dedicated, err := store.Connection(stamp.ProjectID, chatKnowledgeID(source.ID))
		if err != nil {
			return false
		}
		if dedicated != nil && dedicated.SourceChat == source.ID && !dedicated.Disconnected {
			if dedicated.Paused || source.InputAt.Before(dedicated.ObservedAt) {
				return true
			}
			source.TargetBundle = dedicated.ID
			return h.publishCapturedToBundle(stamp, source)
		}
	}
	for id := range heads {
		if projectmemory.ReservedBundle(id) || projectmemory.InternalBundle(id) {
			continue
		}
		source.TargetBundle = id
		if !h.publishCapturedToBundle(stamp, source) {
			complete = false
		}
	}
	return complete
}

func (h *sdkChatHost) publishCapturedToBundle(stamp *sdkMemoryCapture, source projectmemory.CaptureSource) bool {
	store := h.memoryStore().ForBundle(source.TargetBundle)
	settings, err := store.ReadCaptureSettings(stamp.ProjectID, 0)
	if err != nil {
		return false
	}
	if !settings.Enabled {
		return true
	}
	h.mu.Lock()
	allowed := h.memoryCaptureAllowedLocked(stamp, &source)
	contextCurrent := h.memoryContextCurrentLocked(stamp, &source)
	h.mu.Unlock()
	if !allowed {
		return true
	}
	if !contextCurrent {
		return false
	}
	policyRevision := settings.Revision
	connection, err := store.Connection(stamp.ProjectID, source.TargetBundle)
	if err != nil {
		return false
	}
	var connectionVersion uint64
	if connection != nil {
		if connection.Disconnected || connection.Paused || connection.SourceChat != "" && (source.Kind != "chat" || source.ID != connection.SourceChat) {
			return true
		}
		if source.Kind == "kb-source" && source.SourceVersion != connection.Version {
			return false
		}
		if source.Kind == "chat" && source.InputAt.Before(connection.ObservedAt) || source.Kind == "work" && stamp.AdmittedAt.Before(connection.ObservedAt) {
			return true
		}
		connectionVersion = connection.Version
		if connection.Lens.ID != "legacy-project-lens" {
			settings.LensSpec = &connection.Lens
			settings.Lens = connection.Lens.Markdown()
			settings.Revision = connection.Version
		}
	}
	source.LensRevision = settings.Revision
	source.ObservedAt = stamp.AdmittedAt
	if settings.Processor != "default" || h.memoryDefault == nil {
		return false
	}
	selection := h.memoryDefault()
	var previous memoryLearningRun
	if data, readErr := os.ReadFile(h.memoryLearningRunPath(stamp.ProjectID, source)); readErr == nil {
		_ = json.Unmarshal(data, &previous)
	}
	input, processed, err := store.LearningSnapshot(stamp.ProjectID, source, settings, previous.RetryPage)
	if err != nil {
		return false
	}
	if processed {
		return true
	}
	run, admitted := h.beginMemoryLearning(stamp.ProjectID, source, settings, selection, previous)
	if !admitted {
		return false
	}
	runStatus := "preparation-failed"
	if memoryProcessorCapability(selection) != nil {
		runStatus = "blocked-default-capability"
	}
	var committed uint64
	defer func() { h.finishMemoryLearning(stamp.ProjectID, source, run, runStatus, committed) }()
	ctx, cancel := context.WithTimeout(h.goalDispatch.ctx, 90*time.Second)
	defer cancel()
	enrichLearning(ctx, &input)
	payload, err := json.Marshal(input)
	if input.Research != nil && len(payload) > 192<<10 {
		input.Research = nil
		payload, err = json.Marshal(input)
	}
	if err != nil || len(payload) > 192<<10 {
		runStatus = "input-too-large"
		return false
	}
	run.InputBytes = len(payload)
	run.InputDigest = fmt.Sprintf("sha256:%x", sha256.Sum256(payload))
	run.EvidenceIDs = slices.Sorted(maps.Keys(source.Evidence))
	run.NewEvidenceIDs = slices.Clone(source.NewEvidenceIDs)
	run.DocumentPaths = slices.Sorted(maps.Keys(input.Pages))
	run.Truncated = source.Truncated
	if err := writeJobFile(h.memoryLearningRunPath(stamp.ProjectID, source), run); err != nil {
		return false
	}
	if os.MkdirAll(filepath.Join(h.dir, "memory-processor"), 0700) != nil {
		return false
	}
	if memoryProcessorCapability(selection) != nil {
		return false
	}
	currentConnection, readErr := store.Connection(stamp.ProjectID, source.TargetBundle)
	if readErr != nil {
		return false
	}
	if currentConnection != nil && (currentConnection.Disconnected || currentConnection.Version != connectionVersion) {
		return false
	}
	processedResult, err := h.processMemory(ctx, selection, "learn", filepath.Join(h.dir, "memory-processor"), payload)
	if err != nil {
		runStatus = "model-failed"
		run.FailureKind = learningFailureKind(err)
		log.Printf("memory processing %s failed: %s (%s)", source.CompletionID, run.FailureKind, selection.Harness)
		return false
	}
	runStatus = "snapshot-changed"
	result := processedResult.Output
	run.Model = processedResult.Model
	input.Processor = &projectmemory.ProcessorMetadata{Harness: selection.Harness, Provider: selection.Provider, Model: run.Model, Effort: selection.Effort}

	runID := run.ID

	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.memoryCaptureAllowedLocked(stamp, &source) {
		return true
	}
	if h.memoryPolicies[stamp.ProjectID].Revision != policyRevision || !h.memoryContextCurrentLocked(stamp, &source) {
		return false
	}
	currentConnection, readErr = store.Connection(stamp.ProjectID, source.TargetBundle)
	if readErr != nil {
		return false
	}
	if currentConnection != nil && (currentConnection.Disconnected || currentConnection.Version != connectionVersion) {
		return false
	}
	input.Source.JobOutput = source.JobOutput

	runStatus = "publication-rejected"
	committed, err = store.SaveLearning(stamp.ProjectID, runID, run.Model, input, result)
	if err != nil {
		var missing *projectmemory.MissingLearningPage
		if errors.As(err, &missing) {
			run.RetryPage = missing.Path
			run.FailureKind = "missing-page"
		}
		log.Printf("publish %s memory %s: %v", source.Kind, source.ID, err)
		return false
	}
	runStatus = "committed"
	return true
}

// A pass that raced a consent/move change must rebuild its context snapshot.
// The accepted input may be current while its inherited evidence is stale.
func (h *sdkChatHost) memoryContextCurrentLocked(stamp *sdkMemoryCapture, source *projectmemory.CaptureSource) bool {
	if source.Kind != "chat" {
		return true
	}
	chat := h.chats[source.ID]
	if chat == nil {
		return false
	}
	after, err := h.chatLearningBoundaryLocked(chat)
	return err == nil && source.ContextAfter.Equal(after)
}

func (h *sdkChatHost) chatLearningBoundaryLocked(chat *sdkChat) (time.Time, error) {
	after := h.memoryPolicies[chat.WorkspaceID].EnabledAt
	row, err := h.memoryStore().Connection(chat.WorkspaceID, chatKnowledgeID(chat.ID))
	if err != nil {
		return time.Time{}, err
	}
	if row != nil && row.SourceChat == chat.ID {
		boundary := row.ObservedAt
		if row.Disconnected {
			boundary = row.UpdatedAt
		}
		if boundary.After(after) {
			after = boundary
		}
	}
	if chat.MemoryChangedAt != nil && chat.MemoryChangedAt.After(after) {
		after = *chat.MemoryChangedAt
	}
	return after, nil
}

// Caller holds h.mu. Recheck before model disclosure and again before commit.
func (h *sdkChatHost) memoryCaptureAllowedLocked(stamp *sdkMemoryCapture, source *projectmemory.CaptureSource) bool {
	policy := h.memoryPolicies[stamp.ProjectID]
	if h.projects[stamp.ProjectID] == nil || !policy.Enabled || stamp.LensRevision < policy.EnabledSince {
		return false
	}
	switch source.Kind {
	case "chat":
		_, source.JobOutput = h.memoryJobChats.Load(source.ID)
		chat := h.chats[source.ID]
		if chat == nil || !chatAllowsMemory(chat, stamp) || source.InputAt.IsZero() || source.InputAt.Before(policy.EnabledAt) || (chat.MemoryChangedAt != nil && source.InputAt.Before(*chat.MemoryChangedAt)) {
			return false
		}
	case "work":
		item := h.workItems[source.ID]
		if item == nil ||
			len(item.ProjectIDs) != 1 || item.ProjectIDs[0] != stamp.ProjectID {
			return false
		}
		_, jobOwner := h.memoryJobChats.Load(item.OwnerSessionID)
		_, jobCreator := h.memoryJobChats.Load(item.CreatedBy.SessionID)
		source.JobOutput = jobOwner || jobCreator
		if owner := h.chats[item.OwnerSessionID]; owner != nil && !chatAllowsMemory(owner, stamp) {
			return false
		}
	}
	return true
}

func chatAllowsMemory(chat *sdkChat, stamp *sdkMemoryCapture) bool {
	return !chat.MemoryExcluded && chat.WorkspaceID == stamp.ProjectID &&
		(chat.MemoryChangedAt == nil || !stamp.AdmittedAt.Before(*chat.MemoryChangedAt))
}
