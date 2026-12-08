package server

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"slices"
)

type finishedWorkArchiveRequest struct {
	ProjectID         string   `json:"projectId"`
	ExcludeSessionIDs []string `json:"excludeSessionIds"`
}

type finishedWorkArchiveResult struct {
	Archived int            `json:"archived"`
	Skipped  map[string]int `json:"skipped"`
	Failed   []string       `json:"failed"`
}

// This is a reversible, browser-only cleanup, never an agent cancellation tool.
// Candidates are hints: each is revalidated under the same admission fences as
// Work updates and turns immediately before the durable archive write.
func (s *Server) handleSDKChatArchiveFinishedWork(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) && !s.remoteChatBridgeRequest(r) {
		http.Error(w, "finished Work cleanup requires a browser request", http.StatusForbidden)
		return
	}
	var req finishedWorkArchiveRequest
	if json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&req) != nil || len(req.ExcludeSessionIDs) > 32 {
		http.Error(w, "invalid cleanup scope", http.StatusBadRequest)
		return
	}
	h := s.sdkChats
	h.mu.Lock()
	if req.ProjectID != "" && h.projects[req.ProjectID] == nil {
		h.mu.Unlock()
		http.Error(w, "unknown project", http.StatusNotFound)
		return
	}
	candidates := map[string]bool{}
	for _, item := range h.workItems {
		if item.OwnerSessionID != "" && item.Status == "done" {
			c := h.chats[item.OwnerSessionID]
			if c != nil && !c.Archived && (req.ProjectID == "" || c.WorkspaceID == req.ProjectID) {
				candidates[c.ID] = true
			}
		}
	}
	h.mu.Unlock()
	ids := make([]string, 0, len(candidates))
	for id := range candidates {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	result := finishedWorkArchiveResult{Skipped: map[string]int{}, Failed: []string{}}
	for _, id := range ids {
		reason, err := h.archiveFinishedWorkChat(id, req)
		if err != nil {
			log.Printf("finished Work archive %s: %v", id, err)
			result.Failed = append(result.Failed, id)
		} else if reason != "" {
			result.Skipped[reason]++
		} else {
			result.Archived++
		}
	}
	writeSDKJSON(w, http.StatusOK, result)
}

func (h *sdkChatHost) archiveFinishedWorkChat(id string, req finishedWorkArchiveRequest) (string, error) {
	h.workSendMu.Lock()
	defer h.workSendMu.Unlock()
	adapter := h.adapterLock(id)
	adapter.Lock()
	defer adapter.Unlock()
	pending, err := h.unresolvedPeerControlLocked(id)
	if err != nil {
		return "", err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.chats[id]
	if c == nil || c.Archived || c.Purging != "" || (req.ProjectID != "" && c.WorkspaceID != req.ProjectID) {
		return "changed", nil
	}
	if slices.Contains(req.ExcludeSessionIDs, id) {
		return "current", nil
	}
	completed := false
	for _, item := range h.workItems {
		if item.OwnerSessionID != id {
			continue
		}
		if item.Status == "done" {
			completed = true
		} else if item.Status != "cancelled" {
			return "unfinished", nil
		}
	}
	if !completed {
		return "changed", nil
	}
	// Only a positively idle lifecycle is eligible. A live native goal may be
	// between turns; pending peer input and recovery markers also fail closed.
	if pending || c.RecoveryChecking || c.UpdateRecoveryUnix != 0 || !finishedArchiveGoalState(c.GoalState) {
		return "active", nil
	}
	goal, err := h.goals.currentState(*c)
	if err != nil {
		return "", err
	}
	if !finishedArchiveGoalState(goal.State) {
		return "active", nil
	}
	switch c.State {
	case "ready", "idle", "done":
	default:
		return "active", nil
	}
	// No unfinished Work can reach archiveChatLocked, so its shared archive /
	// restore machinery cannot change a Work outcome or cancel a new assignment.
	_, err = h.archiveChatLocked(id, nil)
	return "", err
}

// Unknown and nonterminal goal states fail closed, including between-turn
// continuation and native-acknowledgement states that can look idle in a list.
func finishedArchiveGoalState(state string) bool {
	switch state {
	case "", "not-set", "complete", "completed", "achieved", "cleared", "cancelled":
		return true
	default:
		return false
	}
}
