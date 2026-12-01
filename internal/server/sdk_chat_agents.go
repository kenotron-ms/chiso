package server

import (
	"bufio"
	"cmp"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type sdkAgentEventSpan struct {
	offset int64
	size   int
}

// Keep journal offsets so unrelated tool payloads do not have to stay in
// memory. A tool can precede its delegate.spawned event in the journal.
type sdkAgentHistory struct {
	events  []sdkAgentEventSpan
	tools   map[string]bool
	pending map[string][]sdkAgentEventSpan
	err     error
}

func sdkAgentHistoryCandidate(eventType, toolID string) bool {
	return strings.HasPrefix(eventType, "delegate.") ||
		(toolID != "" && (eventType == "tool.started" || eventType == "tool.completed"))
}

func (index *sdkAgentHistory) add(eventType, toolID string, span sdkAgentEventSpan) bool {
	if strings.HasPrefix(eventType, "delegate.") || index.tools[toolID] {
		index.events = append(index.events, span)
		if eventType == "delegate.spawned" && toolID != "" {
			index.tools[toolID] = true
			if preceding := index.pending[toolID]; len(preceding) > 0 {
				index.events = append(index.events, preceding...)
				delete(index.pending, toolID)
				return true
			}
		}
		return false
	}
	index.pending[toolID] = append(index.pending[toolID], span)
	return false
}

func (index *sdkAgentHistory) sortEvents() {
	slices.SortFunc(index.events, func(a, b sdkAgentEventSpan) int {
		return cmp.Compare(a.offset, b.offset)
	})
}

func newSDKAgentHistory() *sdkAgentHistory {
	return &sdkAgentHistory{
		tools:   make(map[string]bool),
		pending: make(map[string][]sdkAgentEventSpan),
	}
}

func (h *sdkChatHost) indexAgentEventLocked(event sdkEvent, span sdkAgentEventSpan) {
	if h.agentHistory == nil {
		h.agentHistory = make(map[string]*sdkAgentHistory)
	}
	index := h.agentHistory[event.SessionID]
	if index == nil {
		index = newSDKAgentHistory()
		h.agentHistory[event.SessionID] = index
	}
	if index.add(event.Type, event.ToolID, span) {
		index.sortEvents()
	}
}

// Build the projection before serving requests, after journal recovery has
// finished. Subsequent appends maintain it under the chat host mutex.
func (h *sdkChatHost) loadAgentHistory() {
	h.agentHistory = make(map[string]*sdkAgentHistory)
	for id := range h.chats {
		index := newSDKAgentHistory()
		index.err = index.readJournal(filepath.Join(h.dir, id+".ndjson"))
		index.sortEvents()
		if index.err != nil || len(index.events) > 0 || len(index.pending) > 0 {
			h.agentHistory[id] = index
		}
	}
}

func (index *sdkAgentHistory) readJournal(path string) error {
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer file.Close()
	reader := bufio.NewReader(file)
	var offset int64
	for {
		line, err := reader.ReadBytes('\n')
		if err == io.EOF {
			return nil // Ignore an incomplete final record.
		}
		if err != nil {
			return err
		}
		var header struct {
			Type   string `json:"type"`
			ToolID string `json:"toolId"`
		}
		if err := json.Unmarshal(line, &header); err != nil {
			return err
		}
		if sdkAgentHistoryCandidate(header.Type, header.ToolID) {
			index.add(header.Type, header.ToolID, sdkAgentEventSpan{offset: offset, size: len(line)})
		}
		offset += int64(len(line))
	}
}

func (s *Server) handleSDKChatAgents(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	h := s.sdkChats
	h.mu.Lock()
	exists := h.chats[id] != nil
	var spans []sdkAgentEventSpan
	var indexErr error
	if index := h.agentHistory[id]; index != nil {
		spans = slices.Clone(index.events)
		indexErr = index.err
	}
	h.mu.Unlock()
	if !exists {
		http.NotFound(w, r)
		return
	}
	if indexErr != nil {
		http.Error(w, "invalid delegation history", http.StatusInternalServerError)
		return
	}
	if len(spans) == 0 {
		writeSDKJSON(w, http.StatusOK, []sdkEvent{})
		return
	}
	file, err := os.Open(filepath.Join(h.dir, id+".ndjson"))
	if err != nil {
		http.Error(w, "cannot open delegation history", http.StatusInternalServerError)
		return
	}
	defer file.Close()
	events := make([]sdkEvent, 0, len(spans))
	var line []byte
	for _, span := range spans {
		if cap(line) < span.size {
			line = make([]byte, span.size)
		}
		line = line[:span.size]
		var event sdkEvent
		if _, err := file.ReadAt(line, span.offset); err != nil || json.Unmarshal(line, &event) != nil {
			http.Error(w, "invalid delegation history event", http.StatusInternalServerError)
			return
		}
		events = append(events, event)
	}
	writeSDKJSON(w, http.StatusOK, events)
}
