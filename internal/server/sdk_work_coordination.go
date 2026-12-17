package server

import (
	"encoding/json"
	"net/http"
	"sort"
	"strings"
)

type sdkWorkParentChat struct {
	ChatID string `json:"chatId"`
	Scope  string `json:"scope,omitempty"`
}

// Work workers report to Work, never by injecting another creator/parent turn.
// A capability names the sender; canonical Work and immutable spawn ancestry
// establish parents. Namespaces prevent an ID cloned to another SSH account
// from becoming a parent or local worker by coincidence.
func (h *sdkChatHost) workParentChatsLocked(sender string) []sdkWorkParentChat {
	localScope, _ := h.accountScope()
	ancestors := map[string]bool{}
	parents := map[sdkWorkParentChat]bool{}
	for sender != "" && !ancestors[sender] {
		ancestors[sender] = true
		chat := h.chats[sender]
		if chat == nil {
			break
		}
		for _, parent := range chat.WorkParentChats {
			parents[parent] = true
		}
		if chat.ControlParentID != "" {
			if chat.ControlParentScope != "" && chat.ControlParentScope != localScope {
				break
			}
			sender = chat.ControlParentID
		} else {
			sender = chat.SideParentID
		}
	}
	for _, item := range h.workItems {
		if trackingWork(item) {
			continue
		}
		assigned := item.OwnerSessionID
		if assigned == "" && item.Dispatch != nil {
			assigned = item.Dispatch.SessionID
		}
		creator := h.workCreatorLocked(item)
		if creator.SessionID == "" || !ancestors[assigned] {
			continue
		}
		scope := creator.Scope
		if creator.Kind != "remote-chat" {
			scope = localScope
		}
		if creator.SessionID == assigned && scope == localScope {
			continue
		}
		parents[sdkWorkParentChat{ChatID: creator.SessionID, Scope: scope}] = true
	}
	result := make([]sdkWorkParentChat, 0, len(parents))
	for parent := range parents {
		result = append(result, parent)
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Scope != result[j].Scope {
			return result[i].Scope < result[j].Scope
		}
		return result[i].ChatID < result[j].ChatID
	})
	return result
}

func (h *sdkChatHost) workParentTargetLocked(target string, parents []sdkWorkParentChat, targetScope string) bool {
	localScope, _ := h.accountScope()
	for _, parent := range parents {
		// Legacy remote creators have no namespace. Retain their conservative
		// parent restriction instead of guessing an account or admitting a turn.
		if targetScope != "" && parent.Scope != "" && parent.Scope != targetScope {
			continue
		}
		if parent.ChatID == target {
			return true
		}
		if parent.Scope == localScope || parent.Scope == "" {
			if chat := h.chats[parent.ChatID]; chat != nil && (chat.NativeID != "" && chat.NativeID == target || chat.LegacyNativeID != "" && chat.LegacyNativeID == target) {
				return true
			}
		}
	}
	return false
}

func forwardedWorkParents(r *http.Request) []sdkWorkParentChat {
	var parents []sdkWorkParentChat
	_ = json.Unmarshal([]byte(r.Header.Get("X-Chiso-Work-Parent-Chats")), &parents)
	return parents
}

func rejectWorkParentDelivery(w http.ResponseWriter) {
	w.Header().Set("X-Chiso-Input-Outcome", "not-sent")
	writeSDKJSON(w, http.StatusForbidden, map[string]any{
		"error": "Work worker delivery to its creator/parent chat is disabled. Use update_work_item or comment_work_item; use Work needs-attention for a human decision.",
		"code":  "work_parent_delivery_disabled", "retryable": false, "inputCreated": false,
	})
}

// Caller holds h.mu. Forwarded provenance is considered only on the trusted
// SSH bridge; the home proxy overwrites it from its authenticated sender.
func (s *Server) rejectWorkParentDeliveryLocked(w http.ResponseWriter, r *http.Request, sender, target string) bool {
	scope, _ := s.sdkChats.accountScope()
	var parents []sdkWorkParentChat
	if s.remoteAgentChatRequest(r) {
		parents = forwardedWorkParents(r)
		if r.Header.Get("X-Chiso-Remote-Origin-Scope") == "" {
			parents = append(parents, s.sdkChats.workParentChatsLocked(sender)...)
		}
	} else {
		parents = s.sdkChats.workParentChatsLocked(sender)
	}
	if !s.sdkChats.workParentTargetLocked(target, parents, scope) {
		return false
	}
	rejectWorkParentDelivery(w)
	return true
}

// Run before the generic authority denial as well as before control dispatch:
// direct-input attempts get the same explicit non-retryable policy response.
func (s *Server) rejectWorkParentInputRequest(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodPost || !strings.HasPrefix(r.URL.Path, "/api/sdk-chats/") ||
		(r.URL.Path != "/api/sdk-chats/"+r.PathValue("id") && !strings.HasSuffix(r.URL.Path, "/control-send")) {
		return false
	}
	s.sdkChats.mu.Lock()
	defer s.sdkChats.mu.Unlock()
	sender := s.sdkChats.originTokenChats[r.Header.Get("X-Chiso-Origin")]
	if s.remoteAgentChatRequest(r) {
		sender = r.Header.Get("X-Chiso-Remote-Origin-Chat")
	}
	return s.rejectWorkParentDeliveryLocked(w, r, sender, r.PathValue("id"))
}
