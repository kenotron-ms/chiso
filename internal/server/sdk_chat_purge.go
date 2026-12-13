package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

// A preview is a durable, immutable set of archive generations. Confirmation
// selects a subset; stepping a confirmed batch is safe after a lost response.
// No automatic policy ever confirms a preview.
type chatPurgeItem struct {
	ID            string    `json:"id"`
	Title         string    `json:"title,omitempty"`
	Harness       string    `json:"harness"`
	ProjectPath   string    `json:"projectPath,omitempty"`
	ArchivedAt    time.Time `json:"archivedAt"`
	State         string    `json:"state"`
	Detail        string    `json:"detail,omitempty"`
	Native        string    `json:"native"`
	FileBytes     int64     `json:"fileBytes"`
	AttachmentIDs []string  `json:"attachmentIds,omitempty"`
}
type chatPurgeBatch struct {
	ID           string          `json:"id"`
	CreatedAt    time.Time       `json:"createdAt"`
	Cutoff       time.Time       `json:"cutoff"`
	State        string          `json:"state"`
	MissingDates int             `json:"missingDates"`
	Excluded     int             `json:"excluded"`
	More         bool            `json:"more"`
	Items        []chatPurgeItem `json:"items"`
	SQLite       string          `json:"sqlite"`
}

var purgeIDPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

// Serializes receipt read/modify/write, not ordinary chat operations. One step
// handles one chat; no request launches an unbounded background deletion loop.
var chatPurgeMu sync.Mutex

func (h *sdkChatHost) purgeBatchPath(id string) string {
	return filepath.Join(h.dir, "purge-batches", id+".json")
}
func (h *sdkChatHost) savePurgeBatch(batch *chatPurgeBatch) error {
	path := h.purgeBatchPath(batch.ID)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	data, err := json.Marshal(batch)
	if err != nil {
		return err
	}
	return atomicfile.Write(path, data, 0600)
}
func (h *sdkChatHost) readPurgeBatch(id string) (*chatPurgeBatch, error) {
	if !purgeIDPattern.MatchString(id) {
		return nil, errors.New("invalid purge receipt")
	}
	data, err := os.ReadFile(h.purgeBatchPath(id))
	if err != nil {
		return nil, err
	}
	var batch chatPurgeBatch
	err = json.Unmarshal(data, &batch)
	return &batch, err
}

func (h *sdkChatHost) purgeNativeShared(c *sdkChat) bool {
	if c.NativeID == "" {
		return false
	}
	for _, other := range h.chats {
		if other.ID == c.ID {
			continue
		}
		if other.NativeID == c.NativeID || other.LegacyNativeID == c.NativeID {
			return true
		}
		for _, segment := range other.PriorNativeSegments {
			if segment.NativeID == c.NativeID {
				return true
			}
		}
	}
	return false
}
func nativePurgeSupported(c *sdkChat) bool {
	return c.NativeOwned && c.NativeID != "" && slices.Contains([]string{"codex", "claude", "copilot", "opencode"}, c.Harness)
}
func (h *sdkChatHost) nativePurgeDescription(c *sdkChat) string {
	if h.purgeNativeShared(c) {
		return "Retained native history: referenced by another chat"
	}
	if c.Harness == "pi" && strings.HasPrefix(c.NativeID, filepath.Join(h.dir, "pi", c.ID)+string(os.PathSeparator)) {
		return "Retained Pi native history: the installed SDK exposes no permanent deletion API"
	}
	if nativePurgeSupported(c) {
		suffix := ""
		if len(c.PriorNativeSegments) > 0 || c.LegacyNativeID != "" {
			suffix = "; additional native history retained"
		}
		return "Delete exclusively owned native history through the harness API" + suffix
	}

	if c.NativeID == "" && len(c.PriorNativeSegments) == 0 && c.LegacyNativeID == "" {
		return "No native history recorded"
	}
	return "Retained native history; Chiso-owned cleanup is available"
}

func (s *Server) handleSDKChatPurge(w http.ResponseWriter, r *http.Request) {
	// Permanent purge is a browser operation. A harness cannot turn a service
	// request into confirmation, even when it holds a valid MCP capability.
	if !humanBrowserRequest(r) && !s.remoteChatBridgeRequest(r) {
		http.Error(w, "Purge requires explicit confirmation in the browser", 403)
		return
	}
	chatPurgeMu.Lock()
	defer chatPurgeMu.Unlock()
	h := s.sdkChats
	id := r.PathValue("batch")
	if id == "" {
		if r.Method == "GET" {
			batches := []chatPurgeBatch{}
			entries, err := os.ReadDir(filepath.Join(h.dir, "purge-batches"))
			if err != nil && !errors.Is(err, os.ErrNotExist) {
				http.Error(w, err.Error(), 500)
				return
			}
			for _, entry := range entries {
				batch, e := h.readPurgeBatch(strings.TrimSuffix(entry.Name(), ".json"))
				if e != nil {
					continue
				}
				if batch.State == "running" {
					batches = append(batches, *batch)
				}
			}
			sort.Slice(batches, func(i, j int) bool { return batches[i].CreatedAt.After(batches[j].CreatedAt) })
			writeSDKJSON(w, 200, map[string]any{"batches": batches})
			return
		}
		var req struct {
			Cutoff time.Time `json:"cutoff"`
			IDs    []string  `json:"ids"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req) != nil || req.Cutoff.After(time.Now()) {
			http.Error(w, "Choose a cutoff in the past or leave it empty", 400)
			return
		}
		batch := &chatPurgeBatch{ID: sdkID(), CreatedAt: time.Now().UTC(), Cutoff: req.Cutoff, State: "preview", Items: []chatPurgeItem{}, SQLite: "Goal rows are logically removed. SQLite pages become reusable; database file shrinkage and forensic erasure are not promised."}
		h.mu.Lock()
		candidates := []*sdkChat{}
		for _, c := range h.chats {
			if !c.Archived {
				continue
			}
			if len(req.IDs) > 0 && !slices.Contains(req.IDs, c.ID) {
				continue
			}
			if c.ArchivedAt.IsZero() {
				batch.MissingDates++
				if !req.Cutoff.IsZero() {
					continue
				}
			}
			if !req.Cutoff.IsZero() && !c.ArchivedAt.Before(req.Cutoff) {
				continue
			}
			if c.Purging != "" || c.ArchiveCancellation == "unconfirmed" || slices.Contains([]string{"working", "starting", "uncertain"}, c.State) || s.purgeChatMediaBusy(c.ID) {
				batch.Excluded++
				continue
			}
			candidates = append(candidates, c)
		}
		sort.Slice(candidates, func(i, j int) bool {
			if candidates[i].ArchivedAt.Equal(candidates[j].ArchivedAt) {
				return candidates[i].ID < candidates[j].ID
			}
			return candidates[i].ArchivedAt.Before(candidates[j].ArchivedAt)
		})
		for _, c := range candidates {
			batch.Items = append(batch.Items, chatPurgeItem{ID: c.ID, Title: c.Title, Harness: c.Harness, ProjectPath: c.ProjectPath, ArchivedAt: c.ArchivedAt, State: "eligible", Native: h.nativePurgeDescription(c)})
		}
		h.mu.Unlock()
		if err := h.savePurgeBatch(batch); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		writeSDKJSON(w, 200, batch)
		return
	}
	batch, err := h.readPurgeBatch(id)
	if err != nil {
		http.Error(w, err.Error(), 404)
		return
	}
	if r.Method == "GET" {
		writeSDKJSON(w, 200, batch)
		return
	}
	var req struct {
		Action       string   `json:"action"`
		IDs          []string `json:"ids"`
		Confirmation string   `json:"confirmation"`
		Confirmed    bool     `json:"confirmed"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req) != nil {
		http.Error(w, "Invalid purge request", 400)
		return
	}
	switch req.Action {
	case "confirm":
		if batch.State != "preview" {
			writeSDKJSON(w, 200, batch)
			return
		}
		if (!req.Confirmed && req.Confirmation != "PURGE") || len(req.IDs) == 0 {
			http.Error(w, "Select chats and confirm permanent deletion", 400)
			return
		}
		available := make(map[string]bool, len(batch.Items))
		for _, item := range batch.Items {
			available[item.ID] = true
		}
		selected := map[string]bool{}
		for _, id := range req.IDs {
			if selected[id] || !available[id] {
				http.Error(w, "Selection differs from preview", 409)
				return
			}
			selected[id] = true
		}
		for i := range batch.Items {
			if selected[batch.Items[i].ID] {
				batch.Items[i].State = "pending"
			} else {
				batch.Items[i].State = "unselected"
			}
		}
		batch.State = "running"
	case "step":
		if batch.State == "preview" {
			http.Error(w, "Confirm this preview before processing", 409)
			return
		}
		for i := range batch.Items {
			if batch.Items[i].State == "pending" || batch.Items[i].State == "removing" || batch.Items[i].State == "failed" {
				// Persist intent before the first destructive operation. Failure leaves a
				// resumable item rather than silently advancing the cursor.
				item := &batch.Items[i]
				item.State = "removing"
				item.Detail = ""
				if err = h.savePurgeBatch(batch); err != nil {
					http.Error(w, err.Error(), 500)
					return
				}
				if err = s.purgeArchivedChat(batch, item); err != nil {
					item.State = "failed"
					item.Detail = err.Error()
				}
				break
			}
		}
		batch.State = "complete"
		for _, item := range batch.Items {
			if item.State == "pending" || item.State == "removing" || item.State == "failed" {
				batch.State = "running"
				break
			}
		}
	default:
		http.Error(w, "Unknown purge action", 400)
		return
	}
	if err = h.savePurgeBatch(batch); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	writeSDKJSON(w, 200, batch)
}

// Includes only paths owned by the chat, never its project directory, shared
// native stores, Work, memory, or configuration.
func (h *sdkChatHost) purgeChatPaths(id string) []string {
	paths := []string{id + ".ndjson", id + ".branch-context", id + ".json.tmp", "pages/" + id + ".json", "inbox/" + id + ".ndjson", "inbox-attention/" + id + ".json", "goal-receipts/" + id + ".json", "goal-receipts/" + id + ".json.next", "control/" + id, "meetings/" + id, "unified-inputs/" + id, "pi/" + id, "deepseek-patches/" + id + ".json"}
	for i := range paths {
		paths[i] = filepath.Join(h.dir, filepath.FromSlash(paths[i]))
	}
	return paths
}

func purgePathBytes(path string) (int64, error) {
	var size int64
	err := filepath.WalkDir(path, func(_ string, d fs.DirEntry, err error) error {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if !d.IsDir() {
			info, e := d.Info()
			if e != nil {
				return e
			}
			size += info.Size()
		}
		return nil
	})
	return size, err
}

func (s *Server) purgeArchivedChat(batch *chatPurgeBatch, item *chatPurgeItem) error {
	h := s.sdkChats
	h.purgeAdmission.Lock()
	defer h.purgeAdmission.Unlock()
	if !purgeIDPattern.MatchString(item.ID) {
		return errors.New("invalid chat identity")
	}
	h.workSendMu.Lock()
	defer h.workSendMu.Unlock()
	adapter := h.adapterLock(item.ID)
	adapter.Lock()
	defer adapter.Unlock()
	h.mu.Lock()
	defer h.mu.Unlock()
	c := h.chats[item.ID]
	if c == nil {
		// The chat record is removed last. An existing tombstone proves a lost
		// acknowledgement; an arbitrary missing record does not prove cleanup.
		data, err := os.ReadFile(filepath.Join(h.dir, "purged-chats", item.ID+".json"))
		if err != nil {
			return errors.New("chat missing without readable purge receipt")
		}
		var receipt struct {
			ID     string `json:"id"`
			Native string `json:"native"`
		}
		if json.Unmarshal(data, &receipt) != nil || receipt.ID != item.ID || receipt.Native == "" {
			return errors.New("chat purge receipt is invalid")
		}
		item.Native = receipt.Native
		item.Detail = "Already removed by a confirmed purge; original native outcome preserved"
		item.State = "purged"
		item.Title = ""
		item.AttachmentIDs = nil
		return nil
	}
	if c.Purging != "" && c.Purging != batch.ID {
		item.State = "skipped"
		item.Detail = "Claimed by another purge batch"
		return nil
	}
	if c.Purging == "" {
		if !c.Archived || !c.ArchivedAt.Equal(item.ArchivedAt) || c.ArchiveCancellation == "unconfirmed" || slices.Contains([]string{"working", "starting", "uncertain"}, c.State) || s.purgeChatMediaBusy(c.ID) {
			item.State = "skipped"
			item.Detail = "Restored or archive generation changed since preview"
			return nil
		}
		c.Purging = batch.ID
		if err := h.saveLocked(c); err != nil {
			c.Purging = ""
			return err
		}
	}
	// Native support is optional. A missing API or failed native operation must
	// never disable Chiso cleanup. An uncertain native result remains explicit.
	if strings.HasPrefix(item.Native, "Delete exclusively") {
		shared := false
		for _, other := range h.chats {
			if other.ID == c.ID {
				continue
			}
			if other.NativeID == c.NativeID || other.LegacyNativeID == c.NativeID {
				shared = true
			}
			for _, segment := range other.PriorNativeSegments {
				if segment.NativeID == c.NativeID {
					shared = true
				}
			}
		}
		if shared {
			item.Native = "Retained native history: referenced by another chat"
		} else {
			h.mu.Unlock()
			ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
			params := map[string]any{"sessionId": c.ID, "harness": c.Harness, "nativeId": c.NativeID, "cwd": c.ProjectPath, "exclusivelyOwned": true}
			var result json.RawMessage
			var err error
			if c.Harness == "opencode" {
				params["scope"], err = h.accountScope()
			}
			if err == nil {
				result, err = h.callSDK(ctx, "purge-native", params, false)
			}
			cancel()
			h.mu.Lock()
			if err != nil {
				item.Native = "Native cleanup unverified; history may remain (" + err.Error() + ")"
			} else {
				var receipt struct{ Status string }
				_ = json.Unmarshal(result, &receipt)
				if receipt.Status == "deleted" || receipt.Status == "absent" {
					item.Native = "Native history removed through harness API (" + receipt.Status + ")"
					if len(c.PriorNativeSegments) > 0 || c.LegacyNativeID != "" {
						item.Native += "; additional native history retained"
					}
				} else {
					item.Native = "Retained native history: unrecognized deletion receipt"
				}
			}
		}
		if err := h.savePurgeBatch(batch); err != nil {
			return err
		}
	}
	// Gather attachment ownership before deleting the source journal. A receipt
	// retains IDs across partial deletion; titles are cleared when finished.
	if item.AttachmentIDs == nil {
		ids, err := purgeJournalAttachments(filepath.Join(h.dir, c.ID+".ndjson"))
		if err != nil {
			return err
		}
		item.AttachmentIDs = ids
		if err = h.savePurgeBatch(batch); err != nil {
			return err
		}
	}
	for _, child := range h.chats {
		if child.ID == item.ID || child.SideParentID != item.ID {
			continue
		}
		updated := *child
		updated.PurgedSideParentID = item.ID
		updated.SideParentID = ""
		if err := h.saveLocked(&updated); err != nil {
			return err
		}
		*child = updated
		h.notifyChatSnapshotLocked(child)
	}
	// Mark references on independent Work without changing its status, owner or
	// approval. The original identity remains available for audit.
	for _, work := range h.workItems {
		data, err := json.Marshal(work)
		if err != nil {
			return err
		}
		if !bytes.Contains(data, []byte(item.ID)) || slices.Contains(work.PurgedSessionIDs, item.ID) {
			continue
		}
		updated := *work
		updated.PurgedSessionIDs = append(slices.Clone(work.PurgedSessionIDs), item.ID)
		updated.Revision++
		updated.UpdatedAt = time.Now().UTC()
		if err = h.saveWorkLocked(&updated); err != nil {
			return err
		}
	}
	next := map[string]*sdkChatSubscription{}
	for id, sub := range h.subscriptions {
		if sub.SessionID != item.ID {
			copy := *sub
			copy.Sources = slices.DeleteFunc(slices.Clone(sub.Sources), func(id string) bool { return id == item.ID })
			if len(copy.Sources) > 0 || len(sub.Sources) == 0 {
				next[id] = &copy
			}
		}
	}
	if err := h.saveSubscriptionsLocked(next); err != nil {
		return err
	}
	pending, err := os.ReadDir(h.pendingDeliveryDir())
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, entry := range pending {
		path := filepath.Join(h.pendingDeliveryDir(), entry.Name())
		data, e := os.ReadFile(path)
		if e != nil {
			return e
		}
		var plan sdkPendingDelivery
		if e = json.Unmarshal(data, &plan); e != nil {
			return e
		}
		if plan.Event.SessionID == item.ID {
			if e = os.Remove(path); e != nil {
				return e
			}
			continue
		}
		before := len(plan.Inbox)
		plan.Inbox = slices.DeleteFunc(plan.Inbox, func(recipient sdkPendingInbox) bool { return recipient.OwnerSessionID == item.ID })
		if len(plan.Inbox) != before {
			if e = h.savePendingDeliveryLocked(plan); e != nil {
				return e
			}
		}
	}
	if err := h.purgeGoal(item.ID); err != nil {
		return err
	}
	// Refuse attachment deletion when any surviving Chiso data references it.
	// This includes side-chat copies, Notes, Work and shared memory. Ambiguous
	// reads fail closed. The scan excludes the source chat's exclusive paths.
	for _, id := range item.AttachmentIDs {
		shared, err := h.purgeAttachmentShared(item.ID, id)
		if err != nil {
			return err
		}
		if !shared {
			n, e := s.sdkChatAttachments.RemoveUnreferenced(id)
			if e != nil {
				return e
			}
			item.FileBytes += n
		}
	}
	for _, path := range h.purgeChatPaths(item.ID) {
		if filepath.Clean(path) == filepath.Join(h.dir, "pi", item.ID) {
			shared := false
			ownRefs := []string{c.NativeID, c.LegacyNativeID}
			for _, segment := range c.PriorNativeSegments {
				ownRefs = append(ownRefs, segment.NativeID)
			}
			for _, ref := range ownRefs {
				if strings.HasPrefix(ref, path+string(os.PathSeparator)) {
					shared = true
				}
			}
			for _, other := range h.chats {
				if other.ID == item.ID {
					continue
				}
				refs := []string{other.NativeID, other.LegacyNativeID}
				for _, segment := range other.PriorNativeSegments {
					refs = append(refs, segment.NativeID)
				}
				for _, ref := range refs {
					if strings.HasPrefix(ref, path+string(os.PathSeparator)) {
						shared = true
					}
				}
			}
			if shared {
				if c.Harness == "pi" {
					item.Native = "Retained Pi native history: the installed SDK exposes no permanent deletion API"
				}
				continue
			}
		}
		n, err := purgePathBytes(path)
		if err != nil {
			return err
		}
		if err = os.RemoveAll(path); err != nil {
			return err
		}
		item.FileBytes += n
	}
	origins, err := os.ReadDir(filepath.Join(h.dir, "origin"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, entry := range origins {
		if (entry.Name() == item.ID+".token" || strings.HasPrefix(entry.Name(), item.ID+"-")) && strings.HasSuffix(entry.Name(), ".token") {
			if err = os.Remove(filepath.Join(h.dir, "origin", entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
	}
	// Hash-named human intents may mention both source and target. Remove only
	// those sourced by this chat; other chats keep their independent receipts.
	entries, err := os.ReadDir(filepath.Join(h.dir, "human-goal-intents"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, entry := range entries {
		path := filepath.Join(h.dir, "human-goal-intents", entry.Name())
		data, e := os.ReadFile(path)
		if e != nil {
			return e
		}
		var intent goalResumeIntent
		if e = json.Unmarshal(data, &intent); e != nil {
			return e
		}
		if intent.SourceChatID == item.ID {
			if e = os.Remove(path); e != nil {
				return e
			}
		}
	}
	entries, err = os.ReadDir(filepath.Join(h.dir, "purge-batches"))
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		otherID := strings.TrimSuffix(entry.Name(), ".json")
		if otherID == batch.ID {
			continue
		}
		other, e := h.readPurgeBatch(otherID)
		if e != nil {
			return e
		}
		changed := false
		for i := range other.Items {
			if other.Items[i].ID == item.ID {
				other.Items[i].Title = ""
				other.Items[i].AttachmentIDs = nil
				changed = true
			}
		}
		if changed {
			if e = h.savePurgeBatch(other); e != nil {
				return e
			}
		}
	}
	tombstone := filepath.Join(h.dir, "purged-chats", item.ID+".json")
	if err = os.MkdirAll(filepath.Dir(tombstone), 0700); err != nil {
		return err
	}
	receipt, _ := json.Marshal(map[string]any{"id": item.ID, "harness": item.Harness, "purgedAt": time.Now().UTC(), "batch": batch.ID, "native": item.Native, "nativeId": c.NativeID, "priorNativeSegments": c.PriorNativeSegments, "legacyNativeId": c.LegacyNativeID})
	if err = atomicfile.Write(tombstone, receipt, 0600); err != nil {
		return err
	}
	metadataInfo, _ := os.Stat(filepath.Join(h.dir, item.ID+".json"))
	if err = os.Remove(filepath.Join(h.dir, item.ID+".json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if metadataInfo != nil {
		item.FileBytes += metadataInfo.Size()
	}
	for stream := range h.streams[item.ID] {
		close(stream)
	}
	for stream := range h.inboxStreams[item.ID] {
		close(stream)
	}
	delete(h.streams, item.ID)
	delete(h.inboxStreams, item.ID)
	delete(h.agentHistory, item.ID)
	delete(h.unifiedEvents, item.ID)
	delete(h.chats, item.ID)
	delete(h.workInterrupted, item.ID)
	h.forgetChatOriginLocked(item.ID)
	h.notifyCatalogLocked(item.ID)
	if h.goals.onChange != nil {
		h.goals.onChange(item.ID)
	}
	item.Title = ""
	item.AttachmentIDs = nil
	item.State = "purged"
	return nil
}

func (h *sdkChatHost) purgeGoal(id string) error {
	ledger := h.goals
	ledger.mu.Lock()
	defer ledger.mu.Unlock()
	if ledger.err != nil {
		return ledger.err
	}
	tx, err := ledger.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Explicit child order also handles older SQLite databases correctly.
	for _, table := range []string{"goal_compact_observations", "goal_observations", "goal_objective_texts", "goal_observation_migrations", "goals"} {
		if _, err = tx.Exec("DELETE FROM "+table+" WHERE chat_id = ?", id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (h *sdkChatHost) purgeAttachmentShared(chatID, id string) (bool, error) {
	shared := false
	exclusive := append(h.purgeChatPaths(chatID), filepath.Join(h.dir, chatID+".json"))
	err := filepath.WalkDir(h.dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, e := filepath.Rel(h.dir, path)
		if e != nil {
			return e
		}
		if d.IsDir() {
			if rel == "purge-batches" || rel == "purged-chats" {
				return filepath.SkipDir
			}
			for _, p := range exclusive {
				if path == p {
					return filepath.SkipDir
				}
			}
			return nil
		}
		if slices.Contains(exclusive, path) {
			return nil
		}
		// Only text records can carry attachment references. SQLite memory stores
		// are not attachment owners; their source documents are scanned here.
		if !strings.HasSuffix(path, ".json") && !strings.HasSuffix(path, ".ndjson") && !strings.HasSuffix(path, ".jsonl") && !strings.HasSuffix(path, ".txt") && !strings.HasSuffix(path, ".md") && !strings.HasSuffix(path, ".branch-context") {
			return nil
		}
		found, e := purgeFileContains(path, []byte(id))
		if e != nil {
			return fmt.Errorf("check shared attachment references: %w", e)
		}
		shared = shared || found
		return nil
	})
	return shared, err
}

// Serialize finite chat requests with removal. Streaming endpoints release no
// files and are closed by purge; holding a read lock for SSE would starve it.
func (s *Server) chatPurgeBoundary(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		chatPath := id != "" && strings.HasPrefix(r.URL.Path, "/api/sdk-chats/")
		newChat := r.Method == http.MethodPost && r.URL.Path == "/api/sdk-chats"
		if (!chatPath && !newChat) || strings.HasSuffix(r.URL.Path, "/events") {
			next.ServeHTTP(w, r)
			return
		}
		h := s.sdkChats
		h.purgeAdmission.RLock()
		defer h.purgeAdmission.RUnlock()
		h.mu.Lock()
		c := h.chats[id]
		removing := c != nil && c.Purging != ""
		missing := chatPath && c == nil
		h.mu.Unlock()
		if missing {
			w.Header().Set("X-Chiso-Chat-Missing", "true")
			http.NotFound(w, r)
			return
		}
		if removing {
			w.Header().Set("X-Chiso-Recovery", "checking")
			http.Error(w, "Chat is being permanently purged", http.StatusGone)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func purgeJournalAttachments(path string) ([]string, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	ids := []string{}
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 65536), 64<<20)
	for scanner.Scan() {
		var event sdkEvent
		if err = json.Unmarshal(scanner.Bytes(), &event); err != nil {
			return nil, fmt.Errorf("cannot establish attachment ownership from journal: %w", err)
		}
		for _, a := range event.Attachments {
			if purgeIDPattern.MatchString(a.ID) && !slices.Contains(ids, a.ID) {
				ids = append(ids, a.ID)
			}
		}
	}
	return ids, scanner.Err()
}
func purgeFileContains(path string, needle []byte) (bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return false, err
	}
	defer f.Close()
	buffer := make([]byte, 65536+len(needle))
	carry := 0
	for {
		n, e := f.Read(buffer[carry:])
		if bytes.Contains(buffer[:carry+n], needle) {
			return true, nil
		}
		if e == io.EOF {
			return false, nil
		}
		if e != nil {
			return false, e
		}
		total := carry + n
		carry = min(len(needle)-1, total)
		copy(buffer, buffer[total-carry:total])
	}
}

// Active media producers can recreate exclusive files outside ordinary chat
// requests. Their presence makes the chat ineligible until they finish.
func (s *Server) purgeChatMediaBusy(id string) bool {
	if s.meetingCalls != nil {
		s.meetingCalls.mu.Lock()
		defer s.meetingCalls.mu.Unlock()
		for _, call := range s.meetingCalls.byMeeting {
			if call.ChatID == id && time.Now().Before(call.Expires) {
				return true
			}
		}
	}
	entries, err := os.ReadDir(filepath.Join(s.sdkChats.dir, "meetings", id))
	if errors.Is(err, os.ErrNotExist) {
		return false
	}
	if err != nil {
		return true
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		data, e := os.ReadFile(filepath.Join(s.sdkChats.dir, "meetings", id, entry.Name(), "meeting.json"))
		if e != nil {
			return true
		}
		var meeting sdkMeeting
		if json.Unmarshal(data, &meeting) != nil {
			return true
		}
		if meeting.RecordingState == "recording" || meeting.TranscriptState == "queued" || meeting.TranscriptState == "processing" {
			return true
		}
	}
	return false
}
