package crushembedded

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"charm.land/catwalk/v3/pkg/embedded"
	"github.com/charmbracelet/crush/internal/agent/notify"
	mcptools "github.com/charmbracelet/crush/internal/agent/tools/mcp"
	"github.com/charmbracelet/crush/internal/backend"
	"github.com/charmbracelet/crush/internal/config"
	"github.com/charmbracelet/crush/internal/message"
	"github.com/charmbracelet/crush/internal/permission"
	"github.com/charmbracelet/crush/internal/proto"
	"github.com/charmbracelet/crush/internal/pubsub"
	nativesession "github.com/charmbracelet/crush/internal/session"
	"github.com/google/uuid"
)

// Runtime is Crush's transport-independent backend in the caller's process.
// Unlike ACP prompt completion, Send returns at native request admission.
type Runtime struct {
	client        string
	b             *backend.Backend
	ws            *backend.Workspace
	cancel        context.CancelFunc
	emit          func(Event)
	done          chan struct{}
	mu            sync.Mutex
	seen          map[string]string
	closed        bool
	watching      map[string]func()
	active        map[string]string
	lastAssistant map[string]string
	steering      map[string]*steeringReceipt
}

type Event struct {
	SessionID, RunID, InputID, Type, ItemID, Text, Name, ToolID string
	Raw                                                         any
	Failed                                                      bool
}

type Model struct {
	ID      string   `json:"id"`
	Label   string   `json:"label"`
	Efforts []string `json:"efforts,omitempty"`
}
type Provider struct {
	FixedEndpoint bool   `json:"-"`
	Env           string `json:"-"`

	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Configured bool    `json:"configured"`
	Models     []Model `json:"models"`
}
type Catalog struct {
	Provider     string   `json:"provider"`
	Providers    []string `json:"providers"`
	Models       []Model  `json:"models"`
	Model        string   `json:"model"`
	Effort       string   `json:"effort"`
	DefaultModel string   `json:"defaultModel"`
}

// ProviderCatalog is a local snapshot; listing settings executes no config scripts.
var providersOnce sync.Once
var knownProviders []Provider

func ProviderCatalog() []Provider {
	providersOnce.Do(func() {
		for _, p := range embedded.GetAll() {
			knownProviders = append(knownProviders, Provider{ID: string(p.ID), Name: p.Name, Env: strings.TrimPrefix(p.APIKey, "$"), FixedEndpoint: p.ID == "openai" || p.ID == "anthropic" || p.ID == "gemini" || strings.HasPrefix(p.APIEndpoint, "https://") || strings.HasPrefix(p.APIEndpoint, "http://")})
		}
	})
	return knownProviders
}

func Open(ctx context.Context, cwd, data string, emit func(Event)) (*Runtime, error) {
	return OpenAccount(ctx, cwd, data, "", emit)
}
func OpenAccount(ctx context.Context, cwd, data, account string, emit func(Event)) (*Runtime, error) {
	cfg, err := config.LoadWithAccount(ctx, cwd, data, false, account)
	if err != nil {
		return nil, err
	}
	lifetime, cancel := context.WithCancel(context.Background())
	b := backend.New(lifetime, cfg, "", func() {})
	b.DisableIdleShutdown()
	b.DisableWorkspaceAutoClose()
	client := uuid.NewString()
	ws, _, err := b.CreateWorkspace(proto.Workspace{Path: cwd, DataDir: data, ClientID: client, PermissionMode: proto.WorkspacePermissionModeYolo})
	if err != nil {
		cancel()
		return nil, err
	}
	if err = b.AttachClient(ws.ID, client); err != nil {
		cancel()
		return nil, err
	}
	r := &Runtime{client: client, b: b, ws: ws, cancel: cancel, emit: emit, done: make(chan struct{}), seen: map[string]string{}, watching: map[string]func(){}, active: map[string]string{}, lastAssistant: map[string]string{}, steering: map[string]*steeringReceipt{}}
	events, overflow, err := b.SubscribeEventsWithOverflow(lifetime, ws.ID)
	if err != nil {
		r.Close()
		return nil, err
	}
	go func() {
		defer close(r.done)
		for {
			select {
			case <-lifetime.Done():
				return
			case <-overflow:
				r.emit(Event{Type: "session.uncertain", Text: "Crush event stream interrupted"})
				return
			case ev, ok := <-events:
				if !ok {
					return
				}
				r.observe(ev.Payload)
			}
		}
	}()
	return r, nil
}

func (r *Runtime) Catalog() Catalog {
	cfg := r.ws.Cfg.Config()
	result := Catalog{Provider: "configured", Providers: []string{"configured"}, Models: []Model{}}
	selected := cfg.Models[config.SelectedModelTypeLarge]
	if selected.Provider != "" && selected.Model != "" {
		result.Model = selected.Provider + "/" + selected.Model
		result.DefaultModel = result.Model
		result.Effort = selected.ReasoningEffort
	}
	for _, p := range cfg.UsableProviders() {
		for _, m := range p.UsableModels() {
			result.Models = append(result.Models, Model{ID: p.ID + "/" + m.ID, Label: p.Name + " · " + m.Name, Efforts: m.ReasoningEffortLevels()})
		}
	}
	if result.DefaultModel == "" && len(result.Models) > 0 {
		result.Model = result.Models[0].ID
		result.DefaultModel = result.Model
	}
	return result
}

func (r *Runtime) Session(ctx context.Context, id, title string) (string, error) {
	if id != "" {
		if _, err := r.b.GetSession(ctx, r.ws.ID, id); err != nil {
			if errors.Is(err, nativesession.ErrNotFound) {
				return "", errors.New("Crush session unavailable; fork to continue")
			}
			return "", err
		}
	} else {
		session, err := r.b.CreateSession(ctx, r.ws.ID, title)
		if err != nil {
			return "", err
		}
		id = session.ID
	}
	if err := r.b.OwnSession(r.ws.ID, id, r.client); err != nil {
		return "", err
	}
	if err := r.b.SetCurrentSession(ctx, r.ws.ID, r.client, id); err != nil {
		return "", err
	}
	return id, nil
}

func (r *Runtime) Init(ctx context.Context) error { return r.b.InitAgent(ctx, r.ws.ID, false) }

func (r *Runtime) Select(ctx context.Context, sessionID, model, effort string) error {
	if model == "" {
		return nil
	}
	provider, id, ok := strings.Cut(model, "/")
	if !ok || id == "" {
		return errors.New("Choose a provider-qualified Crush model")
	}
	return r.b.SetSessionModel(ctx, r.ws.ID, sessionID, config.SelectedModel{Provider: provider, Model: id, ReasoningEffort: effort})
}

// ConfigureSession attaches only caller-approved MCP tools and context.
func (r *Runtime) ConfigureSession(ctx context.Context, id string, servers json.RawMessage, roots []string, instructions string) error {
	if len(servers) > 0 {
		var m map[string]config.MCPConfig
		if err := json.Unmarshal(servers, &m); err != nil {
			return err
		}
		if err := r.b.SetSessionMCP(r.ws.ID, id, m); err != nil {
			return err
		}
		// Session MCP starts asynchronously. The first model turn must already
		// have the Chiso connection, rather than discovering it on a later turn.
		wait, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		ticker := time.NewTicker(10 * time.Millisecond)
		defer ticker.Stop()
		for name, server := range r.ws.Cfg.Overrides().SessionMCP {
			if !strings.HasPrefix(name, "chiso-") {
				continue
			}
			owns := false
			for _, session := range server.Sessions {
				if session == id {
					owns = true
				}
			}
			if !owns {
				continue
			}
			for {
				state, exists := r.ws.MCPManager.GetStates()[name]
				if exists && state.State == mcptools.StateConnected {
					break
				}
				if exists && (state.State == mcptools.StateError || state.State == mcptools.StateDisabled) {
					return errors.New("Chiso tools could not connect")
				}
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-wait.Done():
					return errors.New("Chiso tools could not connect")
				case <-ticker.C:
				}
			}
		}

	}
	return r.b.SetSessionContext(r.ws.ID, id, config.SessionContext{Roots: roots, SystemPrompt: instructions})
}

func (r *Runtime) Send(id, inputID, text string, attachments json.RawMessage) error {
	if err := r.watch(id); err != nil {
		return err
	}
	msg := proto.AgentMessage{SessionID: id, RunID: inputID, ClientID: r.client, Prompt: text}
	if len(attachments) > 0 {
		var files []struct {
			Path        string `json:"path"`
			Name        string `json:"name"`
			ContentType string `json:"contentType"`
		}
		if err := json.Unmarshal(attachments, &files); err != nil {
			return err
		}
		for _, file := range files {
			data, err := os.ReadFile(file.Path)
			if err != nil {
				return err
			}
			msg.Attachments = append(msg.Attachments, proto.Attachment{FilePath: file.Path, FileName: file.Name, MimeType: file.ContentType, Content: data})
		}
	}
	return r.b.SendMessage(r.ws.ID, msg)
}

func (r *Runtime) Cancel(id string) error { return r.b.CancelSession(r.ws.ID, id) }

func (r *Runtime) Title(ctx context.Context, id, name string) (string, error) {
	if name != "" {
		session, err := r.b.RenameSession(ctx, r.ws.ID, id, name)
		return session.Title, err
	}
	session, err := r.b.GetSession(ctx, r.ws.ID, id)
	return session.Title, err
}

func (r *Runtime) Close() error {
	r.mu.Lock()
	r.closed = true
	unwatch := r.watching
	r.watching = map[string]func(){}
	r.mu.Unlock()
	for _, close := range unwatch {
		close()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := r.b.ShutdownWorkspaces(ctx)
	r.cancel()
	return err
}

func (r *Runtime) observe(payload any) {
	r.mu.Lock()
	closed := r.closed
	r.mu.Unlock()
	if closed {
		return
	}
	switch e := payload.(type) {
	case pubsub.Event[message.Message]:
		if e.Type == pubsub.DeletedEvent {
			return
		}
		m := e.Payload
		if m.Role == message.Assistant {
			r.mu.Lock()
			previous := r.lastAssistant[m.SessionID]
			r.lastAssistant[m.SessionID] = m.ID
			r.mu.Unlock()
			if previous != "" && previous != m.ID {
				r.emit(Event{SessionID: m.SessionID, ItemID: previous, Type: "assistant.interim"})
			}
			r.delta(m.SessionID, m.ID, "assistant.delta", m.Content().Text)
			r.delta(m.SessionID, m.ID+":reasoning", "reasoning.delta", m.ReasoningContent().Thinking)
			for _, tool := range m.ToolCalls() {
				key := tool.ID + ":start"
				r.mu.Lock()
				_, seen := r.seen[key]
				if !seen {
					r.seen[key] = "started"
				}
				r.mu.Unlock()
				if !seen {
					r.emit(Event{SessionID: m.SessionID, Type: "tool.started", ToolID: tool.ID, Name: tool.Name, Raw: tool.Input})
				}
			}
		}
		for _, tool := range m.ToolResults() {
			key := tool.ToolCallID + ":finish"
			r.mu.Lock()
			_, seen := r.seen[key]
			if !seen {
				r.seen[key] = "finished"
			}
			r.mu.Unlock()
			if !seen {
				r.emit(Event{SessionID: m.SessionID, Type: "tool.completed", ToolID: tool.ToolCallID, Name: tool.Name, Text: tool.Content, Raw: tool, Failed: tool.IsError})
			}
		}
	case pubsub.Event[notify.RunComplete]:
		n := e.Payload
		r.mu.Lock()
		if r.closed {
			r.mu.Unlock()
			return
		}
		if steering := r.steering[n.RunID]; steering != nil {
			generation := steering.generation
			r.mu.Unlock()
			r.emit(Event{SessionID: n.SessionID, RunID: generation, InputID: n.RunID, Type: "input.cancelled", Text: n.Error, Failed: n.Error != ""})
			return
		}
		if r.active[n.SessionID] == n.RunID {
			delete(r.active, n.SessionID)
		}
		r.mu.Unlock()
		kind := "turn.completed"
		if n.Cancelled {
			kind = "turn.cancelled"
		} else if n.Error != "" {
			kind = "error"
		}
		r.emit(Event{SessionID: n.SessionID, RunID: n.RunID, InputID: n.RunID, ItemID: n.MessageID, Type: kind, Text: n.Text, Failed: n.Error != ""})
	case pubsub.Event[notify.Notification]:
		if e.Payload.Type == notify.TypeSummarizing && e.Payload.Done {
			r.emit(Event{SessionID: e.Payload.SessionID, Type: "memory.compacted"})
		}
	case pubsub.Event[permission.PermissionRequest]:
		// A headless session cannot answer interactive permission prompts. Deny
		// anything not already permitted by Crush's native yolo policy.
		r.ws.Permissions.Deny(e.Payload)
	}
}

func (r *Runtime) delta(sessionID, id, kind, text string) {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	previous := r.seen[id]
	r.seen[id] = text
	r.mu.Unlock()
	if strings.HasPrefix(text, previous) && len(text) > len(previous) {
		r.emit(Event{SessionID: sessionID, ItemID: id, Type: kind, Text: text[len(previous):]})
	}
}

// Version names the immutable source used by the facade.
func Version() string { return fmt.Sprintf("crush-%s", "04b3db339972") }

// Reload adopts settings without restarting native sessions.
func (r *Runtime) Reload(ctx context.Context) error {
	// Native shared builds refresh lazily when this config pointer changes.
	// Rebuilding the coordinator would join an active turn and delay sends.
	return r.ws.Cfg.ReloadFromDisk(ctx)
}

// Delete removes a session through Crush's own API and verifies its absence.
func (r *Runtime) Delete(ctx context.Context, id string) error {
	_, err := r.b.GetSession(ctx, r.ws.ID, id)
	if errors.Is(err, nativesession.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if err = r.b.DeleteSession(ctx, r.ws.ID, id); err != nil {
		return err
	}
	if _, err = r.b.GetSession(ctx, r.ws.ID, id); !errors.Is(err, nativesession.ErrNotFound) {
		return errors.New("Native deletion is unverified")
	}
	return nil
}

func ProfileDefaults(provider string) (string, string, []string) {
	for _, p := range embedded.GetAll() {
		if string(p.ID) != provider {
			continue
		}
		protocol := string(config.NormalizeProviderType(p.Type))
		endpoint := p.APIEndpoint
		switch provider {
		case "openai":
			endpoint = "https://api.openai.com/v1"
		case "gemini":
			endpoint = "https://generativelanguage.googleapis.com/v1beta/openai"
			protocol = "completions"
		case "anthropic":
			endpoint = "https://api.anthropic.com"
		}
		if !strings.HasPrefix(endpoint, "https://") || strings.ContainsAny(endpoint, "$ {}") || (protocol != "completions" && protocol != "responses" && protocol != "messages") {
			break
		}
		var ids []string
		for _, m := range p.Models {
			ids = append(ids, m.ID)
		}
		return endpoint, protocol, ids
	}
	return "", "", nil
}
