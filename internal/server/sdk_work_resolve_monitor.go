package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"maps"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"syscall"
	"time"

	"github.com/kenotron-ms/chiso/internal/resolvetool"
)

// App-owned observation state is saved atomically with the Work projection.
// Cursors are opaque service values, never observation counts or guessed IDs.
type sdkWorkResolveMonitor struct {
	Watermarks      map[string]int64 `json:"watermarks,omitempty"`
	EventsObserved  uint64           `json:"eventsObserved,omitempty"`
	LastEvent       json.RawMessage  `json:"lastEvent,omitempty"`
	Cursor          string           `json:"cursor,omitempty"`
	Capture         string           `json:"capture,omitempty"`
	CaptureSHA256   string           `json:"captureSha256,omitempty"`
	ActiveCall      string           `json:"activeCall,omitempty"`
	NextAttempt     time.Time        `json:"nextAttempt,omitempty"`
	Failures        int              `json:"failures,omitempty"`
	LastError       string           `json:"lastError,omitempty"`
	LastObservedAt  time.Time        `json:"lastObservedAt,omitempty"`
	Complete        bool             `json:"complete,omitempty"`
	AttentionID     string           `json:"attentionId,omitempty"`
	AttentionTitle  string           `json:"attentionTitle,omitempty"`
	AttentionCallID string           `json:"attentionCallId,omitempty"`
}

func resolveTerminalLifecycle(value string) bool {
	return slices.Contains([]string{"completed", "failed", "cancelled"}, value)
}

func resolveResultObservedAt(result *resolvetool.Result) time.Time {
	var evidence []struct {
		CollectedAt time.Time `json:"collected_at"`
		Source      string    `json:"source"`
	}
	_ = json.Unmarshal(result.Evidence, &evidence)
	// Canonical observe puts the authoritative instance read first. Later
	// artifact/input reads cannot make a historical lifecycle appear newer.
	if len(evidence) > 0 {
		return evidence[0].CollectedAt
	}
	return time.Time{}
}

func resolveMonitorBackoff(failures int) time.Duration {
	seconds := min(300, 5<<min(max(failures-1, 0), 6))
	return time.Duration(seconds)*time.Second + time.Duration(rand.IntN(seconds+1))*time.Second/4
}

// projectResolveMonitor changes no Work status, goal, human hold or input.
// Identical/historical events have no independent lifecycle side effects: the
// exact cursor transaction and current canonical instance observation own those.
func projectResolveMonitor(run *sdkWorkResolveRun, tool *sdkWorkResolveTool, operation resolvetool.Operation) error {
	if tool.Monitor == nil || tool.Monitor.ActiveCall != operation.ID {
		return fmt.Errorf("monitor receipt differs from its retained invocation")
	}
	m := *tool.Monitor
	priorAttention := m.AttentionID
	var data struct {
		Lifecycle      string `json:"lifecycle"`
		NeedsAttention bool   `json:"needs_attention"`
		Pending        []struct {
			ID string `json:"request_id"`
		} `json:"pending_requests"`
		Events *struct {
			Watermarks    map[string]int64 `json:"watermarks"`
			NewEvents     uint64           `json:"new_events"`
			LastEvent     json.RawMessage  `json:"last_event"`
			RequestCursor string           `json:"request_cursor"`
			NextCursor    string           `json:"next_cursor"`
			HasMore       bool             `json:"has_more"`
			Capture       string           `json:"capture_snapshot"`
			SHA256        string           `json:"capture_sha256"`
		} `json:"monitor_events"`
	}
	if err := json.Unmarshal(operation.Result.Data, &data); err != nil {
		return err
	}
	if data.Events != nil {
		if data.Events.RequestCursor != m.Cursor {
			return fmt.Errorf("monitor event cursor differs from its retained watermark")
		}
		for stream, sequence := range m.Watermarks {
			if next, ok := data.Events.Watermarks[stream]; !ok || next < sequence {
				return fmt.Errorf("monitor event stream watermark regressed")
			}
		}
		m.Watermarks = maps.Clone(data.Events.Watermarks)
		m.EventsObserved += data.Events.NewEvents
		if len(data.Events.LastEvent) > 0 && string(data.Events.LastEvent) != "null" {
			m.LastEvent = data.Events.LastEvent
		}
		m.Cursor = data.Events.NextCursor
		m.Capture, m.CaptureSHA256 = data.Events.Capture, data.Events.SHA256
	}
	m.ActiveCall = ""
	m.LastObservedAt = resolveResultObservedAt(operation.Result)
	m.NextAttempt = time.Now().UTC().Add(2 * time.Second)
	if data.Events == nil || data.Lifecycle == "" {
		m.Failures++
		m.LastError = "Resolve monitoring unavailable"
		m.NextAttempt = time.Now().UTC().Add(resolveMonitorBackoff(m.Failures))
		if m.Failures >= 3 {
			m.AttentionID, m.AttentionTitle = "unavailable", "Resolve monitoring unavailable"
		}
	} else {
		m.Failures, m.LastError = 0, ""
	}
	// Questions and terminal reports still warrant attention when event
	// continuation is temporarily unavailable. Completion additionally waits
	// for the final cursor drain; transport failure never becomes completion.
	if data.Lifecycle != "" {
		if data.NeedsAttention {
			ids := make([]string, 0, len(data.Pending))
			for _, request := range data.Pending {
				ids = append(ids, request.ID)
			}
			sort.Strings(ids)
			body, _ := json.Marshal(ids)
			digest := sha256.Sum256(body)
			m.AttentionID = "input:" + hex.EncodeToString(digest[:])
			m.AttentionTitle = "Resolve needs input"
			// Native wait returns early on questions; avoid a tight wait loop.
			m.NextAttempt = time.Now().UTC().Add(30 * time.Second)
		}
		if resolveTerminalLifecycle(data.Lifecycle) {
			m.Complete = data.Events != nil && !data.Events.HasMore
			m.AttentionID = "terminal:" + data.Lifecycle
			m.AttentionTitle = "Resolve · " + data.Lifecycle
		}
	}
	if m.AttentionID != "" && m.AttentionID != priorAttention {
		m.AttentionCallID = operation.ID
	}
	tool.Monitor = &m
	return nil
}

// A fixed admission bound limits both Python processes and simultaneous waits.
// The manager owns all handles until they settle; ordinary chat/session activity
// is irrelevant to monitor admission. The server's shutdown cancels reads only.
func (h *sdkChatHost) resolveMonitorLoop(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	active := map[string]bool{}
	lastStarted := map[string]time.Time{}
	done := make(chan string, 4)
	for {
		h.mu.Lock()
		var ready []*sdkWorkItem
		for _, item := range h.workItems {
			if !resolveWork(item) || item.ResolveRun == nil || item.ResolveRun.Tool == nil {
				continue
			}
			m := item.ResolveRun.Tool.Monitor
			if m != nil && m.AttentionID != "" {
				// Stable journal identity is the durable outbox. A crash between
				// Work save and notification append is retried without input spam.
				h.notifyApplicationLocked(appNotification{
					ID:   "resolve:" + item.ResolveRun.OperationID + ":" + m.AttentionID,
					Type: "work.attention", Severity: "info", Title: m.AttentionTitle,
					Detail: item.Reference, WorkID: item.ID, SessionID: item.OwnerSessionID,
				})
				if m.Failures == 0 {
					for _, incident := range []string{"unavailable", "connection-unavailable"} {
						h.notifyApplicationLocked(appNotification{
							ID:   "resolve:" + item.ResolveRun.OperationID + ":" + incident,
							Type: "work.attention", Resolved: true, WorkID: item.ID,
							SessionID: item.OwnerSessionID,
						})
					}
				}
			}
			if active[item.ID] || m != nil && (m.Complete || m.NextAttempt.After(time.Now())) {
				continue
			}
			// Historical received/verified jobs do not acquire new attention.
			if m == nil && (resolveTerminalLifecycle(item.ResolveRun.Lifecycle) || slices.Contains([]string{"received", "verified", "failed"}, item.ResolveRun.Phase)) {
				continue
			}
			if len(item.ResolveRun.Tool.Calls) != 0 {
				ready = append(ready, item)
			}
		}
		sort.Slice(ready, func(i, j int) bool {
			if lastStarted[ready[i].ID].Equal(lastStarted[ready[j].ID]) {
				return ready[i].ID < ready[j].ID
			}
			return lastStarted[ready[i].ID].Before(lastStarted[ready[j].ID])
		})
		for _, item := range ready {
			if len(active) >= 4 || ctx.Err() != nil {
				break
			}
			id := item.ID
			active[id] = true
			lastStarted[id] = time.Now()
			go func() {
				if err := h.resolveMonitorStep(ctx, id); err != nil && ctx.Err() == nil {
					log.Printf("Resolve monitor %s: %v", id, err)
				}
				done <- id
			}()
		}
		h.mu.Unlock()
		select {
		case <-ctx.Done():
			for len(active) > 0 {
				delete(active, <-done)
			}
			return
		case id := <-done:
			delete(active, id)
		case <-ticker.C:
		}
	}
}

func (h *sdkChatHost) resolveMonitorStep(ctx context.Context, id string) error {
	h.mu.Lock()
	item := h.workItems[id]
	if item == nil || item.ResolveRun == nil || item.ResolveRun.Tool == nil {
		h.mu.Unlock()
		return nil
	}
	root, identity := item.ResolveRun.StateDirectory, item.ResolveRun.OperationID
	lease, err := os.OpenFile(filepath.Join(root, "chiso-monitor.lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		h.mu.Unlock()
		return err
	}
	defer lease.Close()
	if err = syscall.Flock(int(lease.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		h.mu.Unlock()
		return nil // A still-live old reader owns this exact run across restart.
	}
	// Consume app-owned acknowledgements even when no agent ever reads them.
	for _, call := range slices.Clone(item.ResolveRun.Tool.Calls) {
		if call.Applied {
			continue
		}
		op, err := resolvetool.ReadOperation(root, call.ID)
		if err == nil && op.Result != nil {
			if err = h.projectResolveResultLocked(item, op); err != nil {
				h.mu.Unlock()
				return err
			}
			item = h.workItems[id]
		}
	}
	run := *item.ResolveRun
	tool := *run.Tool
	m := sdkWorkResolveMonitor{}
	if tool.Monitor != nil {
		m = *tool.Monitor
	}
	if m.Complete || m.NextAttempt.After(time.Now()) || len(tool.Reference) == 0 {
		h.mu.Unlock()
		return nil
	}
	client, err := h.resolveExecutionClientLocked(ctx, item.Execution)
	if err != nil {
		m.Failures++
		m.LastError = "Resolve connection unavailable"
		m.NextAttempt = time.Now().UTC().Add(resolveMonitorBackoff(m.Failures))
		if m.Failures >= 3 {
			m.AttentionID, m.AttentionTitle = "connection-unavailable", "Resolve connection unavailable"
		}
		tool.Monitor, run.Tool = &m, &tool
		err = h.saveResolveProjectionLocked(item, &run)
		h.mu.Unlock()
		return err
	}
	client.ObservationLease = lease
	callID := m.ActiveCall
	if callID != "" {
		op, readErr := resolvetool.ReadOperation(root, callID)
		if readErr != nil || op.State != "running" {
			// An interrupted read has no remote effects. Preserve its unknown
			// receipt and cursor; a fresh read may observe the same events.
			m.ActiveCall = ""
			m.Failures++
			m.LastError = "Resolve observation interrupted"
			m.NextAttempt = time.Now().UTC().Add(resolveMonitorBackoff(m.Failures))
			tool.Monitor, run.Tool = &m, &tool
			err = h.saveResolveProjectionLocked(item, &run)
			h.mu.Unlock()
			return err
		}
	} else {
		tool.Calls, err = compactResolveReads(root, tool.Calls)
		if err != nil {
			h.mu.Unlock()
			return err
		}
		initializeResolveSequences(&run, &tool)
		tool.NextSequence++
		callID = fmt.Sprintf("%s-monitor-%d", identity, tool.NextSequence)
		tool.Calls = append(slices.Clone(tool.Calls), sdkWorkResolveCall{ID: callID, ClientRef: callID, Capability: "monitor", EffectiveCapability: "monitor", Sequence: tool.NextSequence})
		m.ActiveCall = callID
		tool.Monitor, run.Tool = &m, &tool
		if err = h.saveResolveProjectionLocked(item, &run); err == nil {
			_, err = client.BeginContext(ctx, root, callID, resolvetool.Request{
				Capability: "monitor", StateDirectory: root,
				Arguments: map[string]any{"ref": tool.Reference, "cursor": m.Cursor, "watermarks": m.Watermarks},
			})
		}
		if err != nil {
			h.mu.Unlock()
			return err
		}
	}
	h.mu.Unlock()
	timer := time.NewTicker(time.Second)
	defer timer.Stop()
	for {
		op, err := resolvetool.ReadOperation(root, callID)
		if err != nil {
			return err
		}
		if op.State != "running" {
			if op.Result != nil {
				h.mu.Lock()
				item = h.workItems[id]
				if item != nil && item.ResolveRun != nil && item.ResolveRun.OperationID == identity {
					err = h.projectResolveResultLocked(item, op)
				}
				h.mu.Unlock()
			}
			return err
		}
		select {
		case <-ctx.Done():
			return nil
		case <-timer.C:
		}
	}
}
