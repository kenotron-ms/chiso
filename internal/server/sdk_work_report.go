package server

import (
	"reflect"
	"time"
)

// A report is a server-authored, addressed update, not reference metadata. It
// survives reconnects (including remote creator reads) without creating input,
// waking a chat, or making a historic creator/participant link a notification.
// The full update/evidence history remains on Work; the feed coalesces by Work.
type sdkWorkReport struct {
	Revision     int            `json:"revision"`
	Kind         string         `json:"kind"`
	At           time.Time      `json:"at"`
	Targets      []sdkWorkActor `json:"targets"`
	GoalRevision int            `json:"goalRevision,omitempty"`
}

func (h *sdkChatHost) recordWorkReportLocked(before, after *sdkWorkItem) {
	kind := ""
	if before.PlanProtocol != after.PlanProtocol || len(before.Plan) != len(after.Plan) {
		kind = "plans"
	} else {
		for i, step := range before.Plan {
			if step.ID != after.Plan[i].ID || step.Title != after.Plan[i].Title {
				kind = "plans"
				break
			}
		}
	}
	if kind == "" && (before.Status != after.Status || !reflect.DeepEqual(before.Plan, after.Plan) ||
		before.Progress != after.Progress || before.Outcome != after.Outcome ||
		before.BlockedReason != after.BlockedReason || before.NeedsHuman != after.NeedsHuman) {
		kind = "progress"
	}
	if before.GoalCondition != after.GoalCondition && after.Readiness == "draft" && after.Status == "open" {
		kind = "goal"
	}
	if kind == "" {
		return
	}
	scope, err := h.accountScope()
	if err != nil || scope == "" {
		return // Never publish an unscoped recipient identity.
	}
	creator := h.workCreatorLocked(after)
	targets := []sdkWorkActor{}
	if creator.SessionID != "" {
		if creator.Kind != "remote-chat" {
			creator.Scope = scope
		}
		if creator.Scope != "" {
			targets = append(targets, creator)
		}
	}
	if after.OwnerSessionID != "" && (creator.SessionID != after.OwnerSessionID || creator.Scope != scope) {
		targets = append(targets, sdkWorkActor{Kind: "chat", SessionID: after.OwnerSessionID, Scope: scope})
	}
	after.Report = &sdkWorkReport{Revision: after.Revision, Kind: kind, At: after.UpdatedAt, Targets: targets}
	if kind == "goal" {
		after.Report.GoalRevision = after.GoalRevision
	}
	// Coalesce for each actual recipient, not just for the current owner. An
	// owner change must preserve the former owner's already-addressed report
	// on replay, without addressing future progress to that former owner.
	previous := before.Reports
	if len(previous) == 0 && before.Report != nil {
		previous = []sdkWorkReport{*before.Report}
	}
	after.Reports = nil
	for _, report := range previous {
		retained := []sdkWorkActor{}
		for _, recipient := range report.Targets {
			replaced := false
			for _, target := range targets {
				if recipient.SessionID == target.SessionID && recipient.Scope == target.Scope {
					replaced = true
					break
				}
			}
			if !replaced {
				retained = append(retained, recipient)
			}
		}
		if len(retained) > 0 {
			report.Targets = retained
			after.Reports = append(after.Reports, report)
		}
	}
	if len(targets) > 0 {
		after.Reports = append(after.Reports, *after.Report)
	}
}
