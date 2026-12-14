package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/resolvetool"
)

// ExecutionProvider describes capabilities, not a scheduler. Provider adapters
// own setup and authenticated readiness; Work owns dispatch and acceptance.
type ExecutionProvider struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Setup        []string `json:"setup"`
	Capabilities []string `json:"capabilities"`
}

// Implementations provide setup/checks without owning Work scheduling. A
// provider may expose a subset of lifecycle capabilities; unsupported actions
// remain absent rather than being emulated by a second orchestration loop.
type executionConnectionAdapter interface {
	Descriptor() ExecutionProvider
	Import(context.Context, *sdkChatHost) error
	Check(context.Context, *sdkChatHost, executionConnection) (bool, error)
}
type resolveConnectionAdapter struct{}

func (resolveConnectionAdapter) Descriptor() ExecutionProvider {
	return ExecutionProvider{ID: "resolve", Name: "Resolve", Setup: []string{"add", "import", "signin"}, Capabilities: []string{"projects", "preflight", "upload", "submit", "observe", "questions", "answer", "recover", "receive"}}
}
func (resolveConnectionAdapter) Check(ctx context.Context, h *sdkChatHost, row executionConnection) (bool, error) {
	result, err := resolveConnectionClient(row).Invoke(ctx, resolvetool.Request{Capability: "projects", StateDirectory: h.connectionBindingDir(row.ID), BindingsDirectory: h.connectionBindingDir(row.ID), Arguments: map[string]any{"service": row.Service}})
	return err == nil && result.Outcome == "completed", err
}

var executionConnectionAdapters = map[string]executionConnectionAdapter{"resolve": resolveConnectionAdapter{}}

func executionProviderDescriptors() []ExecutionProvider {
	providers := []ExecutionProvider{}
	for _, adapter := range executionConnectionAdapters {
		providers = append(providers, adapter.Descriptor())
	}
	slices.SortFunc(providers, func(a, b ExecutionProvider) int { return strings.Compare(a.ID, b.ID) })
	return providers
}

type executionConnection struct {
	Auth            string     `json:"auth,omitempty"`
	Guided          bool       `json:"guided,omitempty"`
	ID              string     `json:"id"`
	Scope           string     `json:"scope"`
	Provider        string     `json:"provider"`
	Name            string     `json:"name"`
	Service         string     `json:"service"`
	BindingIdentity string     `json:"bindingIdentity"`
	Revision        int        `json:"revision"`
	Disconnected    bool       `json:"disconnected"` // Legacy wire field: forgotten saved choice, not a remote disconnect.
	Readiness       string     `json:"readiness"`
	Endpoint        string     `json:"endpoint,omitempty"`
	Audience        string     `json:"audience,omitempty"`
	Tenant          string     `json:"tenant,omitempty"`
	Subscription    string     `json:"subscription,omitempty"`
	Account         string     `json:"account,omitempty"`
	IssueCode       string     `json:"issueCode,omitempty"`
	CheckedAt       *time.Time `json:"checkedAt,omitempty"`
}

func (h *sdkChatHost) executionConnectionsPath() string {
	return filepath.Join(h.dir, "execution-connections.json")
}
func (h *sdkChatHost) connectionBindingDir(id string) string {
	return filepath.Join(h.dir, "execution-connections", id)
}

// Caller holds h.mu. Failed/corrupt reads never become an empty writable store.
func (h *sdkChatHost) readExecutionConnectionsLocked() ([]executionConnection, error) {
	data, err := os.ReadFile(h.executionConnectionsPath())
	if os.IsNotExist(err) {
		return []executionConnection{}, nil
	}
	if err != nil {
		return nil, err
	}
	var rows []executionConnection
	err = json.Unmarshal(data, &rows)
	return rows, err
}
func (h *sdkChatHost) saveExecutionConnectionsLocked(rows []executionConnection) error {
	data, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(h.dir, 0700); err != nil {
		return err
	}
	return atomicfile.Write(h.executionConnectionsPath(), data, 0600)
}
func executionConnectionID(scope, provider, identity string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(scope+"\x00"+provider+"\x00"+identity)))
}

// Explicit import adds saved choices, including choices previously forgotten.
// Listing never restores them; project links and old Work are never rewritten.
func (resolveConnectionAdapter) Import(ctx context.Context, h *sdkChatHost) error {
	scope, err := h.accountScope()
	if err != nil {
		return err
	}
	client := resolvetool.Client{Python: os.Getenv("CHISO_RESOLVE_PYTHON")}
	result, err := client.Invoke(ctx, resolvetool.Request{Capability: "connections", StateDirectory: filepath.Join(h.dir, "execution-import")})
	if err != nil || result.Outcome != "completed" {
		return fmt.Errorf("Resolve client unavailable")
	}
	var catalog struct {
		Connections []struct {
			Auth         string `json:"auth"`
			Service      string `json:"service"`
			Identity     string `json:"identity"`
			Endpoint     string `json:"endpoint"`
			Audience     string `json:"audience"`
			Tenant       string `json:"tenant"`
			Subscription string `json:"subscription"`
			Account      string `json:"account"`
		} `json:"connections"`
	}
	if json.Unmarshal(result.Data, &catalog) != nil {
		return fmt.Errorf("Invalid connection catalog")
	}
	for _, entry := range catalog.Connections {
		if entry.Identity == "" || strings.TrimSpace(entry.Service) == "" {
			continue
		}
		id := executionConnectionID(scope, "resolve", entry.Identity+"\x00"+entry.Service)
		h.mu.Lock()
		rows, readErr := h.readExecutionConnectionsLocked()
		index := slices.IndexFunc(rows, func(c executionConnection) bool { return c.ID == id && c.Scope == scope })
		if readErr == nil && index >= 0 && rows[index].Disconnected {
			rows[index].Disconnected = false
			rows[index].Readiness = "unchecked"
			rows[index].CheckedAt = nil
			rows[index].Revision++
			readErr = h.saveExecutionConnectionsLocked(rows)
		}
		h.mu.Unlock()
		if readErr != nil {
			return readErr
		}
		if index >= 0 {
			continue
		}
		retained, retainErr := client.Invoke(ctx, resolvetool.Request{Capability: "retain-binding", Service: entry.Service, StateDirectory: h.connectionBindingDir(id), Arguments: map[string]any{"identity": entry.Identity}})
		if retainErr != nil || retained.Outcome != "completed" {
			return fmt.Errorf("Could not retain connection")
		}
		h.mu.Lock()
		rows, readErr = h.readExecutionConnectionsLocked()
		if readErr == nil && !slices.ContainsFunc(rows, func(c executionConnection) bool { return c.ID == id }) {
			rows = append(rows, executionConnection{ID: id, Scope: scope, Provider: "resolve", Name: entry.Service, Service: entry.Service, BindingIdentity: entry.Identity, Revision: 1, Readiness: "unchecked", Auth: entry.Auth, Endpoint: entry.Endpoint, Audience: entry.Audience, Tenant: entry.Tenant, Subscription: entry.Subscription, Account: entry.Account})
			readErr = h.saveExecutionConnectionsLocked(rows)
		}
		h.mu.Unlock()
		if readErr != nil {
			return readErr
		}
	}
	return nil
}

func (s *Server) handleExecutionConnections(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	h := s.sdkChats
	scope, err := h.accountScope()
	if err != nil {
		http.Error(w, "Account unavailable", 503)
		return
	}
	if r.Method == http.MethodPost {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		provider := r.URL.Query().Get("provider")
		if provider == "" {
			provider = "resolve"
		}
		adapter := executionConnectionAdapters[provider]
		if adapter == nil {
			http.Error(w, "Provider unavailable", 400)
			return
		}
		if adapter.Import(ctx, h) != nil {
			http.Error(w, "Resolve client unavailable", 503)
			return
		}
	}
	metadataCtx, metadataCancel := context.WithTimeout(r.Context(), 15*time.Second)
	h.hydrateExecutionMetadata(metadataCtx, scope)
	metadataCancel()
	h.mu.Lock()
	rows, err := h.readExecutionConnectionsLocked()
	h.mu.Unlock()
	if err != nil {
		http.Error(w, "Could not read connections", 500)
		return
	}
	visible := []executionConnection{}
	for _, row := range rows {
		if row.Scope == scope && !row.Disconnected {
			visible = append(visible, row)
		}
	}
	writeSDKJSON(w, 200, map[string]any{"connections": visible, "providers": executionProviderDescriptors(), "scope": scope})
}

func (s *Server) handleExecutionConnection(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost && r.PathValue("action") != "check" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		ExpectedRevision int    `json:"expectedRevision"`
		Name             string `json:"name"`
		Disconnected     *bool  `json:"disconnected"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil {
		http.Error(w, "Invalid connection", 400)
		return
	}
	h := s.sdkChats
	scope, err := h.accountScope()
	if err != nil {
		http.Error(w, "Account unavailable", 503)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	rows, err := h.readExecutionConnectionsLocked()
	if err != nil {
		http.Error(w, "Could not read connections", 500)
		return
	}
	index := slices.IndexFunc(rows, func(c executionConnection) bool { return c.ID == r.PathValue("id") && c.Scope == scope })
	if index < 0 {
		http.NotFound(w, r)
		return
	}
	row := &rows[index]
	if row.Revision != req.ExpectedRevision {
		http.Error(w, "Connection changed; refresh", 409)
		return
	}
	if r.PathValue("action") == "check" {
		if row.Disconnected {
			http.Error(w, "Add the connection again", 409)
			return
		}
		snapshot := *row
		h.mu.Unlock()
		ctx, cancel := context.WithTimeout(r.Context(), 55*time.Second)
		adapter := executionConnectionAdapters[snapshot.Provider]
		connected := false
		issue := "service_unavailable"
		if snapshot.Provider == "resolve" {
			_, issue = h.connectionProjects(ctx, snapshot)
			connected = issue == ""
		} else if adapter != nil {
			connected, _ = adapter.Check(ctx, h, snapshot)
		}
		cancel()
		h.mu.Lock()
		rows, err = h.readExecutionConnectionsLocked()
		if err != nil {
			http.Error(w, "Could not read connections", 500)
			return
		}
		index = slices.IndexFunc(rows, func(c executionConnection) bool { return c.ID == snapshot.ID && c.Scope == scope })
		if index < 0 || rows[index].Revision != snapshot.Revision {
			http.Error(w, "Connection changed; refresh", 409)
			return
		}
		row = &rows[index]
		now := time.Now().UTC()
		row.CheckedAt = &now
		row.Readiness = "unavailable"
		row.IssueCode = issue
		if connected {
			row.Readiness = "connected"
		}
	} else {
		name := strings.TrimSpace(req.Name)
		if name != "" {
			if len(name) > 100 || strings.ContainsAny(name, "\r\n\t") {
				http.Error(w, "Use a short connection name", 400)
				return
			}
			row.Name = name
		}
		if req.Disconnected != nil {
			row.Disconnected = *req.Disconnected
			row.Readiness = "unchecked"
			row.CheckedAt = nil
		}
	}
	row.Revision++
	if h.saveExecutionConnectionsLocked(rows) != nil {
		http.Error(w, "Could not save connection", 500)
		return
	}
	writeSDKJSON(w, 200, row)
}

// New explicit selections are validated against this host/account. Existing
// execution snapshots continue using their retained binding after Forget.
func (h *sdkChatHost) validateExecutionConnectionLocked(execution *sdkWorkExecution) error {
	if execution == nil || execution.ConnectionID == "" {
		return nil
	}
	scope, err := h.accountScope()
	if err != nil {
		return err
	}
	rows, err := h.readExecutionConnectionsLocked()
	if err != nil {
		return err
	}
	for _, row := range rows {
		if row.ID == execution.ConnectionID && row.Scope == scope && row.Provider == execution.Target && row.Service == execution.Service && !row.Disconnected {
			return nil
		}
	}
	return fmt.Errorf("Choose a saved sandbox connection")
}

// Existing Work can use a forgotten saved binding, but never borrow another
// host/account's connection after a state-directory copy or account change.
// Caller holds h.mu. Empty IDs preserve the legacy canonical binding contract.
func (h *sdkChatHost) executionBindingsDirectoryLocked(execution *sdkWorkExecution) (string, error) {
	if execution == nil || execution.ConnectionID == "" {
		return "", nil
	}
	scope, err := h.accountScope()
	if err != nil {
		return "", err
	}
	rows, err := h.readExecutionConnectionsLocked()
	if err != nil {
		return "", err
	}
	for _, row := range rows {
		if row.ID == execution.ConnectionID && row.Scope == scope && row.Provider == execution.Target && row.Service == execution.Service {
			return h.connectionBindingDir(row.ID), nil
		}
	}
	return "", fmt.Errorf("Connection unavailable for this account or host")
}

// Enrich future filing snapshots only. Legacy records remain byte-for-byte
// selections; a forgotten imported alias cannot silently become a new run.
func (h *sdkChatHost) snapshotExecutionConnectionLocked(execution *sdkWorkExecution) (*sdkWorkExecution, error) {
	snapshot := cloneWorkExecution(execution)
	if snapshot == nil || snapshot.Target != "resolve" {
		return snapshot, nil
	}
	if snapshot.ConnectionID != "" {
		return snapshot, h.validateExecutionConnectionLocked(snapshot)
	}
	rows, err := h.readExecutionConnectionsLocked()
	if err != nil {
		return nil, err
	}
	scope, err := h.accountScope()
	if err != nil {
		return nil, err
	}
	matches := []executionConnection{}
	known := false
	for _, row := range rows {
		if row.Scope == scope && row.Provider == snapshot.Target && row.Service == snapshot.Service {
			known = true
			if !row.Disconnected {
				matches = append(matches, row)
			}
		}
	}
	if len(matches) > 1 {
		return nil, fmt.Errorf("Choose an execution connection")
	}
	if len(matches) == 1 {
		snapshot.ConnectionID = matches[0].ID
	} else if known {
		return nil, fmt.Errorf("Add the sandbox connection again")
	}
	return snapshot, nil
}
