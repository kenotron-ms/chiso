// Package crushchat adapts Crush's native Go backend to Chiso's chat host.
package crushchat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	crush "github.com/charmbracelet/crush/chisoembedded"
	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

type Emit func(map[string]any)
type Host struct {
	mu       sync.Mutex
	dir      string
	emit     Emit
	keys     func() map[string]string
	sessions map[string]*session
}
type session struct {
	mu                             sync.Mutex
	id, native, cwd, model, effort string
	runtime                        *crush.Runtime
	pending                        map[string]bool
	submitted                      map[string]bool
	generation                     string
	catalog                        bool
	memoryRevision                 string
}

func New(dir string, keys func() map[string]string, emit Emit) *Host {
	return &Host{dir: dir, emit: emit, keys: keys, sessions: map[string]*session{}}
}
func Capabilities() map[string]bool {
	return map[string]bool{"interrupt": true, "native_history": true, "live_input": true, "native_steering": false, "approvals": false, "transcript_read": false, "attributed_service_input": false}
}
func str(m map[string]any, k string) string { v, _ := m[k].(string); return v }
func (h *Host) event(s *session, kind string, fields map[string]any) {
	if fields == nil {
		fields = map[string]any{}
	}
	fields["sessionId"], fields["harness"], fields["type"] = s.id, "crush", kind
	h.emit(fields)
}

func (h *Host) Call(ctx context.Context, op string, a map[string]any) (json.RawMessage, error) {
	if op == "purge-native" {
		return h.purge(ctx, a)
	}
	if op == "process-memory" {
		return h.processMemory(ctx, a)
	}
	id := str(a, "sessionId")
	if op == "capabilities" {
		return json.Marshal(map[string]any{"capabilities": Capabilities()})
	}
	if op == "start" || op == "resume" {
		return h.start(ctx, a)
	}
	h.mu.Lock()
	s := h.sessions[id]
	h.mu.Unlock()
	if s == nil {
		if op == "close" {
			return json.RawMessage(`{}`), nil
		}
		return nil, errors.New("Session is not resident; resume it first")
	}
	switch op {
	case "title":
		name := ""
		if str(a, "mode") == "manual" {
			name = str(a, "name")
		}
		title, err := s.runtime.Title(ctx, s.native, name)
		if err != nil {
			return nil, err
		}
		return json.Marshal(map[string]string{"name": title, "source": "manual"})
	case "options", "settings":
		s.mu.Lock()
		if err := h.prepare(s.id); err != nil {
			s.mu.Unlock()
			return nil, errors.New("Check provider settings")
		}
		if err := s.runtime.Reload(ctx); err != nil {
			s.mu.Unlock()
			return nil, errors.New("Check provider settings")
		}
		catalog := s.runtime.Catalog()
		if s.model != "" {
			catalog.Model = s.model
			catalog.Effort = s.effort
		}
		s.mu.Unlock()
		return json.Marshal(catalog)
	case "send":
		input, ok := a["input"].(map[string]any)
		if !ok {
			return nil, errors.New("Crush input is required")
		}
		return h.send(ctx, s, input)
	case "select":
		model, effort := str(a, "model"), str(a, "effort")
		if err := s.runtime.Select(ctx, s.native, model, effort); err != nil {
			return nil, err
		}
		s.mu.Lock()
		s.model, s.effort = model, effort
		s.mu.Unlock()
		return h.Call(ctx, "options", a)
	case "interrupt":
		s.mu.Lock()
		generation := s.generation
		busy := len(s.pending) > 0
		s.mu.Unlock()
		if expected := str(a, "expectedGenerationId"); expected != "" && expected != generation {
			return json.Marshal(map[string]string{"status": "not-current"})
		}
		if !busy {
			return json.Marshal(map[string]string{"status": "idle"})
		}
		if err := s.runtime.Cancel(s.native); err != nil {
			return nil, err
		}
		return json.Marshal(map[string]string{"status": "requested", "generationId": generation})
	case "close":
		if expected := str(a, "expectedHarness"); expected != "" && expected != "crush" {
			return json.RawMessage(`{}`), nil
		}
		if expected := str(a, "expectedNativeId"); expected != "" && expected != s.native {
			return json.RawMessage(`{}`), nil
		}
		h.mu.Lock()
		delete(h.sessions, id)
		h.mu.Unlock()
		s.runtime.Close()
		if s.catalog {
			_ = os.RemoveAll(filepath.Join(h.dir, s.id))
		}
		return json.RawMessage(`{}`), nil
	case "inspect-turn":
		s.mu.Lock()
		busy := len(s.pending) > 0
		s.mu.Unlock()
		return json.Marshal(map[string]any{"active": busy, "nativeId": s.native})
	default:
		return nil, fmt.Errorf("Crush does not support %s", op)
	}
}

func (h *Host) start(ctx context.Context, a map[string]any) (json.RawMessage, error) {
	id, cwd := str(a, "sessionId"), str(a, "cwd")
	if id == "" || filepath.Base(id) != id || !filepath.IsAbs(cwd) {
		return nil, errors.New("Invalid Crush session or workspace")
	}
	h.mu.Lock()
	previous := h.sessions[id]
	h.mu.Unlock()
	if previous != nil {
		return json.Marshal(map[string]any{"sessionId": id, "capabilities": Capabilities()})
	}
	if err := h.prepare(id); err != nil {
		return nil, err
	}
	cleanupCatalog := a["catalog"] == true
	defer func() {
		if cleanupCatalog {
			_ = os.RemoveAll(filepath.Join(h.dir, id))
		}
	}()

	s := &session{id: id, cwd: cwd, pending: map[string]bool{}, submitted: map[string]bool{}}
	runtime, err := crush.Open(ctx, cwd, filepath.Join(h.dir, id), func(event crush.Event) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if event.SessionID != "" && event.SessionID != s.native {
			return
		}
		if event.Type == "memory.compacted" {
			s.memoryRevision = ""
		}
		if event.RunID != "" {
			delete(s.pending, event.RunID)
		}
		fields := map[string]any{"generationId": event.RunID, "inputId": event.RunID, "itemId": event.ItemID, "text": event.Text, "name": event.Name, "toolId": event.ToolID, "raw": event.Raw, "failed": event.Failed}
		if event.Type == "error" {
			fields["message"] = "Crush turn failed"
		}
		h.event(s, event.Type, fields)
	})
	if err != nil {
		return nil, err
	}
	s.runtime = runtime
	attached := false
	defer func() {
		if !attached {
			runtime.Close()
		}
	}()
	s.catalog, _ = a["catalog"].(bool)
	if !s.catalog {
		s.native, err = runtime.Session(ctx, str(a, "nativeId"), str(a, "openingTitle"))
		if err != nil {
			return nil, err
		}
		roots := []string{}
		if raw, ok := a["sourceFolders"].([]string); ok {
			roots = raw
		}
		servers, _ := json.Marshal(a["nativeMCP"])
		if string(servers) == "null" {
			servers = nil
		}
		if err = runtime.ConfigureSession(ctx, s.native, servers, roots, str(a, "developerInstructions")); err != nil {
			return nil, err
		}
		if err = runtime.Init(ctx); err != nil {
			return nil, err
		}
		model, effort := str(a, "model"), str(a, "effort")
		if model != "" {
			if err = runtime.Select(ctx, s.native, model, effort); err != nil {
				return nil, err
			}
			s.model, s.effort = model, effort
		}
	}
	h.mu.Lock()
	if h.sessions[id] != nil {
		h.mu.Unlock()
		return nil, errors.New("Crush session is already attaching")
	}
	h.sessions[id] = s
	cleanupCatalog = false
	h.mu.Unlock()
	attached = true
	if s.native != "" {
		h.event(s, "session.started", map[string]any{"nativeId": s.native, "capabilities": Capabilities(), "model": s.model, "effort": s.effort})
	}
	return json.Marshal(map[string]any{"sessionId": id, "nativeId": s.native, "capabilities": Capabilities()})
}

func (h *Host) send(ctx context.Context, s *session, input map[string]any) (json.RawMessage, error) {
	id := str(input, "id")
	if id == "" {
		return nil, &Refused{"Input identity is required"}
	}
	// Serialize native admission and the receipt publication with event delivery.
	// SendMessage returns on acceptance; no provider request is replayed here.
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.submitted[id] {
		return nil, &Refused{"Input already accepted"}
	}
	if err := h.prepare(s.id); err != nil {
		return nil, &Refused{"Check Crush session settings"}
	}
	if err := s.runtime.Reload(ctx); err != nil {
		return nil, &Refused{"Check provider settings"}
	}
	content, memoryReceipt := s.memoryPrompt(input)
	attachments, _ := json.Marshal(input["attachments"])
	if string(attachments) == "null" {
		attachments = nil
	}
	if err := s.runtime.Send(s.native, id, content, attachments); err != nil {
		return nil, &Refused{"Crush could not accept this message"}
	}
	s.pending[id] = true
	s.submitted[id] = true
	s.generation = id
	h.event(s, "input.accepted", map[string]any{"inputId": id, "generationId": id, "text": str(input, "content"), "kind": str(input, "kind"), "source": str(input, "source"), "origin": input["origin"]})
	h.event(s, "turn.started", map[string]any{"generationId": id})
	if memoryReceipt != nil {
		s.memoryRevision, _ = memoryReceipt["revision"].(string)
		h.event(s, "memory.context", map[string]any{"inputId": id, "raw": memoryReceipt})
	}
	return json.Marshal(map[string]any{"status": "accepted", "inputId": id})
}

func (h *Host) Close() {
	h.mu.Lock()
	sessions := h.sessions
	h.sessions = map[string]*session{}
	h.mu.Unlock()
	for _, s := range sessions {
		s.runtime.Close()
	}
}
func (h *Host) Running() bool { h.mu.Lock(); defer h.mu.Unlock(); return len(h.sessions) > 0 }

// prepare projects the shared key store into Crush-owned workspace config.
// Other native settings and session history remain owned by Crush.
func (h *Host) prepare(id string) error {
	dir := filepath.Join(h.dir, id)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	path := filepath.Join(dir, "crush.json")
	cfg := map[string]any{}
	if data, err := os.ReadFile(path); err == nil {
		if err = json.Unmarshal(data, &cfg); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	providers := map[string]any{}
	accounts, err := crush.ProviderAccounts()
	if err != nil {
		return err
	}
	if h.keys != nil {
		for id, key := range h.keys() {
			if accounts[id].SignedIn {
				continue
			}
			// The upstream resolver parses a here-document word. Escape its
			// expansion characters; quote marks would become key bytes.
			literal := strings.NewReplacer("\\", "\\\\", "$", "\\$", "`", "\\`").Replace(key)
			providers[id] = map[string]string{"api_key": literal}
		}
	}
	cfg["providers"] = providers
	data, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	return atomicfile.Write(path, data, 0600)
}
