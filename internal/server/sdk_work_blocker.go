package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"time"
)

type operationalDependencyContextKey struct{}

// An agent's own native pause is not authority to clear Work gates. Keep the
// generic control route fenced too, including when the assignment moved away
// from this chat. A standalone authorized goal retains its own-pause behavior.
// Caller holds h.mu (and the Work send fence for execution admission).
func (h *sdkChatHost) checkAgentWorkResumeLocked(chatID string, document goalDocument) error {
	workID := ""
	for _, revision := range document.Revisions {
		if revision.Revision != document.RequestedRevision {
			continue
		}
		for _, prefix := range []string{"filed-work:", "human-work-approval:", "human-work-replacement:"} {
			if strings.HasPrefix(revision.Provenance, prefix) {
				workID = strings.TrimPrefix(revision.Provenance, prefix)
			}
		}
	}
	if workID == "" {
		if document.Mode == "muxterm-work" {
			return errors.New("Work goal has no confirmed assignment; generic agent resume denied")
		}
		return nil
	}
	item := h.workItems[workID]
	if item == nil || !workGoalMatches(item, chatID, document) || item.GoalReplacement != nil {
		return errors.New("Work owner or filed goal changed; generic agent resume denied")
	}
	if item.NeedsHuman || item.HeldByHuman {
		return errors.New("Work human hold or pending decision requires verified human resume")
	}
	if item.Status != "active" || item.Readiness != "ready" || item.BlockedReason != "" {
		return errors.New("Work remains stopped; use scoped blocker resolution or verified human resume")
	}
	if len(h.workWaitingOnLocked(item)) != 0 || slices.ContainsFunc(item.Plan, func(step sdkWorkStep) bool { return step.Status == "blocked" }) ||
		slices.ContainsFunc(document.Blockers, func(b operationalBlocker) bool { return b.WorkID == item.ID && b.Status == "blocked" }) {
		return errors.New("Work still has unresolved blockers or dependencies; generic agent resume denied")
	}
	return nil
}

// Blocker generations belong to one assignment and one approved objective.
// Reusing an ID after resolution creates a new generation, never a new right
// to replay an earlier continuation.
type operationalBlocker struct {
	ID               string     `json:"id"`
	Revision         int        `json:"revision"`
	WorkID           string     `json:"workId"`
	Owner            string     `json:"ownerSessionId"`
	GoalRevision     int        `json:"goalRevision"`
	WorkGoalRevision int        `json:"workGoalRevision"`
	StepID           string     `json:"stepId"`
	Kind             string     `json:"kind"`
	Target           string     `json:"target"`
	Reason           string     `json:"reason"`
	Status           string     `json:"status"`
	RecordedAt       time.Time  `json:"recordedAt"`
	ResolvedAt       *time.Time `json:"resolvedAt,omitempty"`
	Evidence         string     `json:"evidence,omitempty"`
}

type operationalResume struct {
	RequestDigest    string `json:"requestDigest"`
	WorkID           string `json:"workId"`
	Owner            string `json:"ownerSessionId"`
	WorkGoalRevision int    `json:"workGoalRevision"`
	BlockerID        string `json:"blockerId"`
	BlockerRevision  int    `json:"blockerRevision"`
}

type workBlockerRequest struct {
	Action           string    `json:"action"`
	ClientRef        string    `json:"clientRef"`
	ExpectedRevision int       `json:"expectedRevision"`
	ExpectedVersion  int       `json:"expectedVersion"`
	BlockerID        string    `json:"blockerId"`
	BlockerRevision  int       `json:"blockerRevision"`
	StepID           string    `json:"stepId"`
	Kind             string    `json:"kind"`
	Target           string    `json:"target"`
	Reason           string    `json:"reason"`
	Evidence         string    `json:"evidence"`
	ObservedAt       time.Time `json:"observedAt"`
}

func (s *Server) handleWorkBlocker(w http.ResponseWriter, r *http.Request) {
	h := s.sdkChats
	var req workBlockerRequest
	if r.Method != http.MethodGet {
		if json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&req) != nil ||
			!slices.Contains([]string{"record", "resolve"}, req.Action) || req.ClientRef == "" || len(req.ClientRef) > 200 ||
			req.BlockerID == "" || len(req.BlockerID) > 128 || len(req.Reason) > 2000 || len(req.Evidence) > 4000 {
			http.Error(w, "action, clientRef and blockerId are required with bounded evidence", 400)
			return
		}
	}
	// Reads must remain available while native admission holds the send fence.
	if r.Method != http.MethodGet {
		h.workSendMu.Lock()
		defer h.workSendMu.Unlock()
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	item, err := h.resolveWorkReferenceLocked(r.PathValue("id"))
	if err != nil || item == nil || h.chats[item.OwnerSessionID] == nil {
		http.Error(w, "Work has no current owner", 409)
		return
	}
	chat := *h.chats[item.OwnerSessionID]
	doc, err := h.goals.updateGoal(chat, nil, false)
	if err != nil {
		http.Error(w, err.Error(), 503)
		return
	}
	respond := func(status string, receipt *goalReceipt) {
		currentWork := h.workItems[item.ID]
		receipts := []goalReceipt{}
		for _, entry := range doc.Receipts {
			if entry.Operational != nil && entry.Operational.WorkID == item.ID {
				receipts = append(receipts, entry)
			}
		}
		writeSDKJSON(w, 200, map[string]any{"status": status, "workId": item.ID, "workRevision": currentWork.Revision,
			"ownerSessionId": chat.ID, "goalRevision": doc.RequestedRevision, "controlVersion": doc.ControlVersion,
			"state": doc.State, "humanPaused": doc.HumanPaused, "blockers": doc.Blockers, "receipt": receipt, "receipts": receipts,
			"workStatus": currentWork.Status, "needsHuman": currentWork.NeedsHuman, "heldByHuman": currentWork.HeldByHuman,
			"readiness": currentWork.Readiness, "blockedReason": currentWork.BlockedReason, "nextAction": currentWork.NextAction,
			"waitingOn": h.workWaitingOnLocked(currentWork)})
	}
	if r.Method == http.MethodGet {
		respond("observed", nil)
		return
	}
	requestBytes, _ := json.Marshal(req)
	digest := sha256.Sum256(requestBytes)
	requestDigest := hex.EncodeToString(digest[:])
	origin, valid := h.controlOriginLocked(r.Header.Get("X-Muxterm-Origin"), chat.ID)
	if owner, ok := r.Context().Value(operationalDependencyContextKey{}).(string); ok && owner == chat.ID && req.Action == "resolve" {
		origin, valid = sdkEventOrigin{Type: "chat-message", ChatID: owner}, true
	}
	if !valid || origin.Type != "chat-message" || (origin.ChatID != chat.ID &&
		origin.ChatID != h.workCreatorLocked(item).SessionID && !slices.Contains(item.SessionIDs, origin.ChatID)) {
		http.Error(w, "current owner, creator or participating chat capability required", 403)
		return
	}
	// Reconcile an uncertain HTTP acknowledgement before checking current fences.
	// The generation key also deduplicates calls with a different clientRef.
	for _, receipt := range doc.Receipts {
		op := receipt.Operational
		if op == nil || op.WorkID != item.ID {
			if receipt.ID == req.ClientRef {
				http.Error(w, "clientRef already used for another goal operation", 409)
				return
			}
			continue
		}
		if receipt.ID == req.ClientRef {
			if op.RequestDigest != requestDigest || receipt.Actor != origin.ChatID || receipt.Action != "blocker-"+req.Action || op.BlockerID != req.BlockerID || op.BlockerRevision != req.BlockerRevision {
				http.Error(w, "clientRef already used for another request", 409)
				return
			}
			respond(receipt.Status, &receipt)
			return
		}
		if req.Action == "resolve" && receipt.Action == "blocker-resolve" && op.BlockerID == req.BlockerID && op.BlockerRevision == req.BlockerRevision {
			respond(receipt.Status, &receipt)
			return
		}
	}
	if item.Revision != req.ExpectedRevision || doc.ControlVersion != req.ExpectedVersion || !workGoalMatches(item, chat.ID, doc) ||
		chat.Archived || item.GoalReplacement != nil || !slices.Contains([]string{"active", "blocked"}, item.Status) ||
		doc.RequestedRevision == 0 || doc.AppliedRevision != doc.RequestedRevision || doc.ExecutionAuthorizedRevision != doc.RequestedRevision {
		http.Error(w, "Work owner, objective, authorization or revision changed; inspect current records", 409)
		return
	}
	for _, receipt := range doc.Receipts {
		if receipt.Status == "dispatching" || receipt.Status == "uncertain" && receipt.Revision == doc.RequestedRevision {
			http.Error(w, "native admission pending or uncertain; inspect the existing receipt without replay", 423)
			return
		}
	}
	copy := *item
	copy.Plan, copy.Updates = slices.Clone(item.Plan), slices.Clone(item.Updates)
	blockers := slices.Clone(doc.Blockers)
	index := slices.IndexFunc(blockers, func(b operationalBlocker) bool { return b.WorkID == item.ID && b.ID == req.BlockerID })
	status, detail := "recorded", req.Reason
	// Free-form Work blockers may predate structured operational records.
	// Never erase a new or unrelated reason simply because plan steps cleared.
	coveredReason := item.BlockedReason == "" || slices.ContainsFunc(doc.Blockers, func(b operationalBlocker) bool {
		return b.WorkID == item.ID && b.Reason == item.BlockedReason
	})
	if req.Action == "record" {
		if item.Status == "blocked" && !coveredReason && req.Reason != item.BlockedReason {
			http.Error(w, "existing Work blocker must remain: classify its exact reason or resolve it separately", 409)
			return
		}
		if index < 0 && len(blockers) >= 32 {
			http.Error(w, "at most 32 blocker identities per goal", 400)
			return
		}
		if origin.ChatID != chat.ID || req.Reason == "" || req.StepID == "" || !slices.Contains([]string{"dependency", "service"}, req.Kind) {
			http.Error(w, "only owner may record an operational blocker with reason, stepId, kind and target", 403)
			return
		}
		step := slices.IndexFunc(copy.Plan, func(step sdkWorkStep) bool {
			return step.ID == req.StepID && step.Status != "done" && step.Status != "skipped"
		})
		if step < 0 {
			http.Error(w, "blocker must name an unfinished plan step", 409)
			return
		}
		if req.Kind == "dependency" && (!slices.Contains(item.DependsOn, req.Target) || h.workItems[req.Target] == nil) {
			http.Error(w, "dependency target must be a recorded Work dependency", 400)
			return
		}
		if req.Kind == "service" {
			u, err := url.Parse(req.Target)
			if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" || !slices.Contains([]string{"http", "https"}, u.Scheme) || len(req.Target) > 2000 {
				http.Error(w, "service target must be an HTTP(S) health URL without credentials or fragment", 400)
				return
			}
		}
		revision := 1
		if index >= 0 {
			if blockers[index].Status == "blocked" {
				http.Error(w, "blocker already open; resolve its current generation", 409)
				return
			}
			revision = blockers[index].Revision + 1
		}
		if req.BlockerRevision != revision {
			http.Error(w, "expected next blocker generation required", 409)
			return
		}
		b := operationalBlocker{ID: req.BlockerID, Revision: revision, WorkID: item.ID, Owner: chat.ID, GoalRevision: doc.RequestedRevision,
			WorkGoalRevision: item.GoalRevision, StepID: req.StepID, Kind: req.Kind, Target: req.Target, Reason: req.Reason, Status: "blocked", RecordedAt: time.Now().UTC()}
		if index < 0 {
			blockers = append(blockers, b)
		} else {
			blockers[index] = b
		}
		copy.Plan[step].Status = "blocked"
		copy.Status, copy.BlockedReason = "blocked", req.Reason
	} else {
		if index < 0 {
			http.Error(w, "recorded blocker not found", 404)
			return
		}
		b := &blockers[index]
		if !doc.HumanPaused && !slices.Contains([]string{"blocked", "paused"}, doc.State) {
			http.Error(w, "goal must be confirmed blocked or paused before resolving operational blockers", 409)
			return
		}
		if r.Context().Value(operationalDependencyContextKey{}) != nil && b.Kind != "dependency" {
			http.Error(w, "dependency reconciliation cannot resolve service or human gates", 403)
			return
		}
		if b.Revision != req.BlockerRevision || b.Status != "blocked" || b.Owner != chat.ID || b.GoalRevision != doc.RequestedRevision || b.WorkGoalRevision != item.GoalRevision {
			http.Error(w, "blocker generation, owner or objective changed", 409)
			return
		}
		if strings.TrimSpace(req.Evidence) == "" || req.ObservedAt.Before(b.RecordedAt) || time.Since(req.ObservedAt) > 5*time.Minute || time.Until(req.ObservedAt) > 10*time.Second {
			http.Error(w, "concrete evidence observed after recording and within five minutes is required", 400)
			return
		}
		// The service check runs without host locks. Recheck every fence after
		// acquiring them again; the original HTTP request cannot authorize a
		// changed owner, blocker, human hold or objective.
		if b.Kind == "service" {
			h.mu.Unlock()
			h.workSendMu.Unlock()
			probe := probeOperationalService(r.Context(), b.Target)
			h.workSendMu.Lock()
			h.mu.Lock()
			latest, readErr := h.goals.updateGoal(chat, nil, false)
			if h.workItems[item.ID].Revision != item.Revision || readErr != nil || latest.Version != doc.Version {
				http.Error(w, "Work or goal changed during service probe; inspect before retry", 409)
				return
			}
			if probe != nil {
				http.Error(w, "service recovery unverified: "+probe.Error(), 409)
				return
			}
			detail = "Server health probe returned HTTP 200. " + req.Evidence
		} else {
			dependency := h.workItems[b.Target]
			if dependency == nil || dependency.Status != "done" {
				http.Error(w, "dependency is not done", 409)
				return
			}
			detail = fmt.Sprintf("Dependency %s done at revision %d. %s", dependency.Reference, dependency.Revision, req.Evidence)
		}
		now := time.Now().UTC()
		b.Status, b.ResolvedAt, b.Evidence = "resolved", &now, detail
		status = "blocked"
		for i := range copy.Plan {
			if copy.Plan[i].ID != b.StepID || copy.Plan[i].Status != "blocked" {
				continue
			}
			stillBlocked := slices.ContainsFunc(blockers, func(other operationalBlocker) bool {
				return other.WorkID == item.ID && other.Status == "blocked" && other.StepID == b.StepID
			})
			if !stillBlocked {
				copy.Plan[i].Status = "in_progress"
			}
		}
		remaining := !coveredReason || slices.ContainsFunc(blockers, func(other operationalBlocker) bool { return other.WorkID == item.ID && other.Status == "blocked" }) ||
			slices.ContainsFunc(copy.Plan, func(step sdkWorkStep) bool { return step.Status == "blocked" }) || len(h.workWaitingOnLocked(item)) > 0
		if !remaining && !item.NeedsHuman && !item.HeldByHuman && item.Readiness == "ready" && !doc.HumanPaused && slices.Contains([]string{"blocked", "paused"}, doc.State) {
			status = "dispatching"
			copy.Status, copy.BlockedReason = "active", ""
		} else {
			detail += " Continuation withheld: remaining blockers, human decision/hold, or goal not confirmed stopped."
		}
	}
	op := &operationalResume{RequestDigest: requestDigest, WorkID: item.ID, Owner: chat.ID, WorkGoalRevision: item.GoalRevision, BlockerID: req.BlockerID, BlockerRevision: req.BlockerRevision}
	receipt := goalReceipt{ID: req.ClientRef, Action: "blocker-" + req.Action, Operational: op, Actor: origin.ChatID, Revision: doc.RequestedRevision, Status: status, Detail: detail, At: time.Now().UTC(), Evidence: []string{req.Evidence}}
	doc, err = h.goals.update(chat, func(d *goalDocument) error {
		if d.Version != doc.Version {
			return errGoalConflict
		}
		d.Blockers = blockers
		d.ControlVersion++
		receipt.ControlVersion = d.ControlVersion
		d.Receipts = append(d.Receipts, receipt)
		if status == "dispatching" {
			d.State = "resuming"
			d.AgentPauseRevision = 0
		}
		return nil
	})
	if err != nil {
		http.Error(w, err.Error(), 503)
		return
	}
	copy.PlanRevision++
	copy.Revision++
	copy.UpdatedAt = time.Now().UTC()
	copy.Updates = append(copy.Updates, sdkWorkUpdate{ID: sdkID(), ClientRef: "blocker:" + req.ClientRef, At: copy.UpdatedAt, Actor: sdkWorkActor{Kind: "chat", SessionID: origin.ChatID}, Summary: "Operational blocker " + req.Action, Text: detail, Status: copy.Status})
	if err = h.saveWorkLocked(&copy); err != nil {
		doc, _ = h.goals.update(chat, func(d *goalDocument) error {
			for i := range d.Receipts {
				if d.Receipts[i].ID == req.ClientRef {
					d.Receipts[i].Status = "failed"
					d.Receipts[i].Detail = "Work synchronization failed before dispatch: " + err.Error()
				}
			}
			d.State = "uncertain"
			return nil
		})
		http.Error(w, "Work synchronization failed; inspect durable receipt before retry: "+err.Error(), 503)
		return
	}
	// Managed Work projects its stopped state during the Work save.
	if current, readErr := h.goals.updateGoal(chat, nil, false); readErr == nil {
		doc = current
	}
	if status == "dispatching" {
		go h.dispatchGoal(chat, req.ClientRef, "resume", item.GoalCondition, false, doc.RequestedRevision, doc.ControlVersion, "")
	}
	respond(status, &receipt)
}

func probeOperationalService(ctx context.Context, target string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return err
	}
	// No ambient credentials, proxy credentials, cookies or redirects.
	transport := &http.Transport{}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("health redirects are not evidence") }}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", res.StatusCode)
	}
	return nil
}

// The existing Work wake/ticker loop recovers completed prerequisites after
// an idle period or restart. It uses the same revision checks and receipts as
// MCP, and never retries a generation whose admission is already recorded.
func (s *Server) reconcileOperationalDependencies(ctx context.Context) {
	h := s.sdkChats
	type candidate struct {
		workID, owner string
		request       workBlockerRequest
	}
	var candidates []candidate
	h.mu.Lock()
	for _, item := range h.workItems {
		chat := h.chats[item.OwnerSessionID]
		if chat == nil || chat.Archived || item.Status != "blocked" || item.NeedsHuman || item.HeldByHuman {
			continue
		}
		doc, err := h.goals.updateGoal(*chat, nil, false)
		if err != nil || doc.HumanPaused || !slices.Contains([]string{"blocked", "paused"}, doc.State) || !workGoalMatches(item, chat.ID, doc) {
			continue
		}
		for _, b := range doc.Blockers {
			dependency := h.workItems[b.Target]
			if b.WorkID != item.ID || b.Status != "blocked" || b.Kind != "dependency" || dependency == nil || dependency.Status != "done" {
				continue
			}
			candidates = append(candidates, candidate{item.ID, chat.ID, workBlockerRequest{Action: "resolve", ClientRef: fmt.Sprintf("dependency-resolved:%s:%s:%d", item.ID, b.ID, b.Revision), ExpectedRevision: item.Revision, ExpectedVersion: doc.ControlVersion, BlockerID: b.ID, BlockerRevision: b.Revision, Evidence: fmt.Sprintf("Work reconciliation observed %s done at revision %d", dependency.Reference, dependency.Revision), ObservedAt: time.Now().UTC()}})
			break
		}
	}
	h.mu.Unlock()
	for _, c := range candidates {
		if ctx.Err() != nil {
			return
		}
		body, _ := json.Marshal(c.request)
		r := httptest.NewRequestWithContext(context.WithValue(ctx, operationalDependencyContextKey{}, c.owner), http.MethodPost, "/api/sdk-work/"+c.workID+"/blockers", bytes.NewReader(body))
		r.SetPathValue("id", c.workID)
		response := httptest.NewRecorder()
		s.handleWorkBlocker(response, r)
		if response.Code != http.StatusOK {
			// Fence changes are retried by inspection on the next wake. No native
			// operation is retried once its durable generation receipt exists.
			continue
		}
	}
}

// A process can stop after recording uncertainty but before projecting it
// onto Work. Recover that projection without issuing another native command.
func (s *Server) reconcileOperationalResumeFailures() {
	h := s.sdkChats
	// A current human resume owns its own pending/failed acknowledgement.
	// Do not project an older failure across that newer admission boundary.
	h.workSendMu.RLock()
	defer h.workSendMu.RUnlock()
	type failure struct {
		chat      sdkChat
		receiptID string
	}
	var failures []failure
	h.mu.Lock()
	for _, item := range h.workItems {
		chat := h.chats[item.OwnerSessionID]
		if item.Status != "active" || chat == nil {
			continue
		}
		doc, err := h.goals.updateGoal(*chat, nil, false)
		if err != nil || !workGoalMatches(item, chat.ID, doc) {
			continue
		}
		for _, receipt := range doc.Receipts {
			if receipt.Operational != nil && receipt.Operational.WorkID == item.ID && receipt.Revision == doc.RequestedRevision &&
				slices.Contains([]string{"failed", "uncertain", "unsupported"}, receipt.Status) {
				// A later explicit human resume supersedes the inspection gate.
				superseded := slices.ContainsFunc(doc.Receipts, func(later goalReceipt) bool {
					return later.ControlVersion > receipt.ControlVersion && later.Revision == doc.RequestedRevision &&
						(later.Action == "resume" || later.Action == "start") &&
						(later.HumanIntent != nil || strings.HasPrefix(later.Actor, "human:") || strings.HasPrefix(later.Actor, "human-browser")) && slices.Contains([]string{"dispatching", "acknowledged"}, later.Status)
				})
				if !superseded {
					failures = append(failures, failure{*chat, receipt.ID})
					break
				}
			}
		}
	}
	h.mu.Unlock()
	for _, f := range failures {
		h.reconcileGoalResumeFailure(f.chat, f.receiptID)
	}
}
