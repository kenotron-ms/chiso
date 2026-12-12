package server

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const maxNativeGoalAdmissionAttempts = 3

type workKickoffAdmission struct {
	ref     string
	attempt int
}

func workKickoffRef(item *sdkWorkItem) string {
	ref := "work-start:" + item.ID + ":" + item.Dispatch.ClientRef
	if len(ref) > 256 {
		return fmt.Sprintf("work-start:%s:%x", item.ID, sha256.Sum256([]byte(ref)))
	}
	return ref
}

func workStarting(item *sdkWorkItem) bool {
	return item != nil && item.Dispatch != nil && item.Dispatch.State == "starting" &&
		(item.Status == "open" && item.OwnerSessionID == "" ||
			item.Status == "active" && item.OwnerSessionID == item.Dispatch.SessionID)
}

func (h *sdkChatHost) workKickoffEligibleLocked(item *sdkWorkItem) bool {
	if !workStarting(item) || item.Dispatch.GoalMode != "native" || item.Dispatch.WorkGoalRevision != 0 && item.Dispatch.WorkGoalRevision != item.GoalRevision || item.Readiness != "ready" || item.HeldByHuman || !workGoalDispatchAuthorized(item) ||
		len(h.workWaitingOnLocked(item)) != 0 {
		return false
	}
	worker := h.chats[item.Dispatch.SessionID]
	projects := h.workProjectIDsLocked(item)
	if worker == nil || worker.Archived || len(projects) != 1 || worker.WorkspaceID != projects[0] {
		return false
	}
	project := h.projects[projects[0]]
	if project == nil || project.WorkPaused {
		return false
	}
	limit := project.WorkParallelism
	if limit < 1 {
		limit = defaultWorkParallelism
	}
	return h.workActiveCountLocked(projects[0], item.ID) < limit
}

// Historical application kickoff admissions can never send new input.
// Native goal control and its observed generation are the only Work start.
func (h *sdkChatHost) checkWorkKickoffLocked(workID, chatID, ref string, admission workKickoffAdmission) bool {
	return false
}

// A missing receipt proves the control send did not reach the sidecar.
// Once its receipt exists, only positive evidence can resolve the ambiguity.
func (h *sdkChatHost) workKickoffReceiptLocked(item *sdkWorkItem) (exists, accepted bool, err error) {
	return h.workInputReceiptLocked(item, workKickoffRef(item))
}

func (h *sdkChatHost) workInputReceiptLocked(item *sdkWorkItem, ref string) (exists, accepted bool, err error) {
	chatID := item.Dispatch.SessionID
	data, err := os.ReadFile(h.controlPath(chatID, ref))
	if os.IsNotExist(err) {
		return false, false, nil
	}
	if err != nil {
		return true, false, err
	}
	var receipt sdkControlReceipt
	if json.Unmarshal(data, &receipt) != nil || receipt.SessionID != chatID || receipt.WorkID != item.ID ||
		receipt.ClientRef != ref || receipt.InputID == "" {
		return true, false, errors.New("invalid kickoff receipt")
	}
	if receipt.Status == "accepted" || h.workKickoffEventLocked(chatID, receipt.InputID) {
		return true, true, nil
	}
	if receipt.Detail != "" {
		return true, false, errors.New(receipt.Detail)
	}
	return true, false, nil
}

func (h *sdkChatHost) workKickoffEventLocked(chatID, inputID string) bool {
	f, err := os.Open(filepath.Join(h.dir, chatID+".ndjson"))
	if err != nil {
		return false
	}
	defer f.Close()
	scan := bufio.NewScanner(f)
	scan.Buffer(make([]byte, 64*1024), 8*1024*1024)
	for scan.Scan() {
		var event sdkEvent
		if json.Unmarshal(scan.Bytes(), &event) != nil {
			continue
		}
		switch event.Type {
		case "input.accepted", "input.delivered":
			if event.InputID == inputID {
				return true
			}
		case "turn.completed", "turn.cancelled":
			if slices.Contains(event.InputIDs, inputID) {
				return true
			}
		}
	}
	return false
}

// Uncertainty belongs to a dispatch attempt, not to the owner's latest status
// checkpoint. A receipt can settle that attempt without overriding a later
// Work decision. Terminal records and changed assignments are never repaired.
func awaitingLateWorkKickoff(item *sdkWorkItem) bool {
	if item == nil || item.Dispatch == nil || item.Dispatch.GoalMode != "native" || item.Dispatch.State != "uncertain" ||
		item.OwnerSessionID != item.Dispatch.SessionID || item.Dispatch.SessionID == "" ||
		(item.Status != "active" && item.Status != "blocked") || item.HeldByHuman || item.Readiness != "ready" ||
		item.Dispatch.WorkGoalRevision != item.GoalRevision || item.Dispatch.AssignmentRevision < 1 ||
		item.Dispatch.AssignmentRevision > item.Revision || !workGoalDispatchAuthorized(item) {
		return false
	}
	return item.Dispatch.Detail == "chat input acceptance was not confirmed" ||
		strings.HasPrefix(item.Dispatch.Detail, "Kickoff delivery could not be confirmed.") ||
		strings.HasPrefix(item.Dispatch.Detail, "Native goal activation could not be confirmed.")
}

// Only the untouched dispatcher block can be cleared. Owner progress, a new
// blocker, and an independent request for human action retain their fields.
func dispatchOwnsWorkBlock(item *sdkWorkItem) bool {
	if item.Status != "blocked" || item.BlockedReason != "Chiso could not confirm whether the selected worker started." {
		return false
	}
	for i := len(item.Updates) - 1; i >= 0; i-- {
		update := item.Updates[i]
		if update.ClientRef == "dispatch-outcome:"+item.Dispatch.ClientRef && update.Actor.Kind == "external-tool" && update.Status == "blocked" {
			return true
		}
		if update.Status != "" || update.BlockedReason != nil || update.NeedsHuman != nil || update.Readiness != nil {
			return false
		}
	}
	return false
}

func dispatchOwnsWorkNextAction(item *sdkWorkItem) bool {
	for i := len(item.Updates) - 1; i >= 0; i-- {
		update := item.Updates[i]
		if update.NextAction == nil {
			continue
		}
		return update.Actor.Kind == "external-tool" && update.ClientRef == "dispatch-outcome:"+item.Dispatch.ClientRef &&
			*update.NextAction == item.NextAction
	}
	return false
}

func (s *Server) reconcileWorkKickoffs(ctx context.Context) {
	h := s.sdkChats
	var pending []string
	h.mu.Lock()
	for id, item := range h.workItems {
		if workStarting(item) || awaitingLateWorkKickoff(item) {
			pending = append(pending, id)
		}
	}
	h.mu.Unlock()
	for _, id := range pending {
		if ctx.Err() != nil {
			return
		}
		s.reconcileWorkKickoff(ctx, id)
	}
}

func (h *sdkChatHost) recoverLateWorkKickoffLocked(item *sdkWorkItem) {
	copy := *item
	dispatch := *item.Dispatch
	now := time.Now().UTC()
	dispatch.State, dispatch.Detail, dispatch.UpdatedAt = "sent", "", now
	copy.Dispatch = &dispatch
	if dispatchOwnsWorkBlock(item) {
		copy.Status, copy.BlockedReason, copy.NeedsHuman = "active", "", false
		copy.NextAction = "The assigned worker can continue this Work."
	} else if dispatchOwnsWorkNextAction(item) {
		copy.NextAction = ""
	}
	copy.UpdatedAt = now
	copy.Revision++
	copy.Updates = append(slices.Clone(item.Updates), sdkWorkUpdate{
		ID: sdkID(), ClientRef: "dispatch-recovered:" + dispatch.ClientRef, At: now,
		Actor: sdkWorkActor{Kind: "external-tool"}, Summary: "Confirmed the original worker received kickoff",
		Text:   "Matched the original dispatch receipt; no kickoff or goal control was replayed. Previous dispatch detail: " + item.Dispatch.Detail,
		Status: copy.Status, NextAction: &copy.NextAction, LinkedSessionID: dispatch.SessionID,
	})
	if err := h.saveWorkLocked(&copy); err != nil {
		log.Printf("recover late Work kickoff %s: %v", item.ID, err)
	}
}

func (s *Server) reconcileWorkKickoff(ctx context.Context, id string) {
	h := s.sdkChats
	h.mu.Lock()
	item := h.workItems[id]
	native := item != nil && item.Dispatch != nil && item.Dispatch.GoalMode == "native"
	h.mu.Unlock()
	if native {
		s.reconcileNativeWorkKickoff(ctx, id)
	}
}
