package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/resolvetool"
)

type resolveAzureAccount struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Tenant string `json:"tenantId"`
	User   struct {
		Name string `json:"name"`
	} `json:"user"`
}

func resolveClient() resolvetool.Client {
	client := resolvetool.Client{Python: os.Getenv("CHISO_RESOLVE_PYTHON")}
	// Keep Chiso's config/cache isolation. Git's existing gh credential helper
	// still needs the user's actual account store to read the pinned client repo.
	if os.Getenv("GH_CONFIG_DIR") == "" && isChisoSandboxPath(os.Getenv("XDG_CONFIG_HOME")) {
		if home, err := os.UserHomeDir(); err == nil {
			dir := filepath.Join(home, ".config", "gh")
			if info, err := os.Stat(dir); err == nil && info.IsDir() {
				client.GitHubConfigDirectory = dir
			}
		}
	}
	return client
}
func resolveAccounts(ctx context.Context) ([]resolveAzureAccount, error) {
	cmd := exec.CommandContext(ctx, "az", "account", "list", "--output", "json")
	output, err := cmd.Output()
	if err != nil || len(output) > 2<<20 {
		return nil, fmt.Errorf("Azure accounts unavailable")
	}
	var accounts []resolveAzureAccount
	if json.Unmarshal(output, &accounts) != nil {
		return nil, fmt.Errorf("Azure accounts unavailable")
	}
	return accounts, nil
}
func resolveEndpoint(value string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(value))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Path != "" && u.Path != "/") || u.Opaque != "" {
		return "", fmt.Errorf("Use an HTTPS service URL")
	}
	return "https://" + strings.ToLower(u.Host), nil
}
func resolveIssue(result resolvetool.Result) string {
	var issues []struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(result.Issues, &issues)
	if len(issues) > 0 {
		return issues[0].Code
	}
	return "service_unavailable"
}
func resolveRecovery(code string) string {
	switch code {
	case "client_missing", "python_missing":
		return "Install Resolve client"
	case "service_auth", "service_auth_token":
		return "Sign in to Azure"
	case "service_auth_policy":
		return "Complete Azure sign-in"
	case "service_auth_audience":
		return "Check the audience"
	case "service_auth_context":
		return "Check the Azure account"
	case "http_401", "http_403", "access_denied", "service_forbidden":
		return "Access denied"
	default:
		return "Connection unavailable"
	}
}

func resolveConnectionRecovery(row executionConnection, code string) string {
	if code == "service_auth_audience" && row.Audience == "api://amplifier-resolve" && (row.Endpoint == "https://resolve.amplifier.ms" || row.Endpoint == "https://staging-resolve.amplifier.ms") {
		return "Check the Azure account"
	}
	return resolveRecovery(code)
}

// Setup reads only account metadata. Tokens remain in Azure CLI's private store.
func (s *Server) handleResolveSetup(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	result, err := resolveClient().Invoke(ctx, resolvetool.Request{Capability: "readiness"})
	accounts, accountErr := resolveAccounts(ctx)
	if accounts == nil {
		accounts = []resolveAzureAccount{}
	}
	_, azErr := exec.LookPath("az")
	_, uvErr := exec.LookPath("uv")
	writeSDKJSON(w, 200, map[string]any{"clientReady": err == nil && result.Outcome == "completed", "installSupported": uvErr == nil && os.Getenv("CHISO_RESOLVE_PYTHON") == "", "azureAvailable": azErr == nil, "accounts": accounts, "accountsAvailable": accountErr == nil})
}

func (s *Server) handleResolveClientInstall(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	root := filepath.Join(s.sdkChats.dir, "resolve-client-setup")
	// One retained invocation per setup attempt. The browser reads this exact ID;
	// it never restarts a timed-out installation by polling.
	if r.Method == http.MethodGet {
		op, err := resolvetool.ReadOperation(root, r.PathValue("call"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		writeSDKJSON(w, 200, op)
		return
	}
	var req struct {
		CallID string `json:"callId"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req) != nil || len(req.CallID) != 32 || strings.Trim(req.CallID, "0123456789abcdef") != "" {
		http.Error(w, "Invalid installation", 400)
		return
	}
	op, err := resolveClient().Begin(root, req.CallID, resolvetool.Request{Capability: "install-client", StateDirectory: root})
	if err != nil {
		http.Error(w, "Client installation unavailable", 409)
		return
	}
	writeSDKJSON(w, 202, op)
}

func (s *Server) handleResolveConnectionCreate(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Name             string `json:"name"`
		Endpoint         string `json:"endpoint"`
		Audience         string `json:"audience"`
		Subscription     string `json:"subscription"`
		ReplaceID        string `json:"replaceId"`
		ExpectedRevision int    `json:"expectedRevision"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil {
		http.Error(w, "Invalid connection", 400)
		return
	}
	endpoint, err := resolveEndpoint(req.Endpoint)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len(name) > 100 || strings.ContainsAny(name, "\r\n\t") {
		http.Error(w, "Use a short connection name", 400)
		return
	}
	audience := strings.TrimSpace(req.Audience)
	if endpoint == "https://resolve.amplifier.ms" || endpoint == "https://staging-resolve.amplifier.ms" {
		audience = "api://amplifier-resolve"
	}
	if audience == "" || len(audience) > 512 || strings.ContainsAny(audience, "\r\n\t ") {
		http.Error(w, "Enter the service audience", 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	accounts, err := resolveAccounts(ctx)
	if err != nil {
		http.Error(w, "Sign in to Azure", 409)
		return
	}
	i := slices.IndexFunc(accounts, func(a resolveAzureAccount) bool { return a.ID == req.Subscription })
	if i < 0 || accounts[i].Tenant == "" || accounts[i].User.Name == "" {
		http.Error(w, "Choose an Azure account", 409)
		return
	}
	account := accounts[i]
	h := s.sdkChats
	scope, err := h.accountScope()
	if err != nil {
		http.Error(w, "Account unavailable", 503)
		return
	}
	// Serialize local configuration and replacement against Forget/project reads.
	h.mu.Lock()
	defer h.mu.Unlock()
	rows, err := h.readExecutionConnectionsLocked()
	if err != nil {
		http.Error(w, "Could not read connections", 500)
		return
	}
	replaced := -1
	if req.ReplaceID != "" {
		replaced = slices.IndexFunc(rows, func(c executionConnection) bool { return c.ID == req.ReplaceID && c.Scope == scope && !c.Disconnected })
		if replaced < 0 || rows[replaced].Revision != req.ExpectedRevision {
			http.Error(w, "Connection changed; refresh", 409)
			return
		}
	}
	configDir := filepath.Join(h.dir, "resolve-configured-bindings")
	result, err := resolveClient().Invoke(ctx, resolvetool.Request{Capability: "configure-connection", StateDirectory: configDir, Arguments: map[string]any{"binding": map[string]any{"endpoint": endpoint, "auth": "az", "audience": audience, "tenant": account.Tenant, "subscription": account.ID, "credential_context": account.User.Name}}})
	if err != nil || result.Outcome != "completed" {
		http.Error(w, "Install Resolve client", 503)
		return
	}
	var binding struct {
		Service  string `json:"service"`
		Identity string `json:"identity"`
	}
	if json.Unmarshal(result.Data, &binding) != nil || binding.Identity == "" || binding.Service == "" {
		http.Error(w, "Could not save connection", 500)
		return
	}
	id := executionConnectionID(scope, "resolve", binding.Identity+"\x00"+binding.Service)
	retained, err := resolveClient().Invoke(ctx, resolvetool.Request{Capability: "retain-binding", StateDirectory: h.connectionBindingDir(id), BindingsDirectory: configDir, Service: binding.Service, Arguments: map[string]any{"identity": binding.Identity}})
	if err != nil || retained.Outcome != "completed" {
		http.Error(w, "Could not retain connection", 500)
		return
	}
	index := slices.IndexFunc(rows, func(c executionConnection) bool { return c.ID == id && c.Scope == scope })
	row := executionConnection{ID: id, Scope: scope, Provider: "resolve", Name: name, Service: binding.Service, BindingIdentity: binding.Identity, Revision: 1, Readiness: "unchecked", Endpoint: endpoint, Audience: audience, Tenant: account.Tenant, Subscription: account.ID, Account: account.User.Name}
	if index >= 0 {
		row.Revision = rows[index].Revision + 1
		rows[index] = row
	} else {
		rows = append(rows, row)
	}
	if replaced >= 0 && rows[replaced].ID != id {
		rows[replaced].Disconnected = true
		rows[replaced].Revision++
	}
	if h.saveExecutionConnectionsLocked(rows) != nil {
		http.Error(w, "Could not save connection", 500)
		return
	}
	writeSDKJSON(w, 200, row)
}

type resolveMemberProject struct {
	ID       string `json:"project_id"`
	Name     string `json:"name"`
	Archived bool   `json:"archived"`
}

func (h *sdkChatHost) connectionProjects(ctx context.Context, row executionConnection) ([]resolveMemberProject, string) {
	// Guided setup names its intended account. If Azure CLI later selects
	// another principal for that subscription, fail before contacting Resolve.
	// Legacy opaque credential-context labels remain canonical-client owned.
	if row.Subscription != "" && strings.Contains(row.Account, "@") {
		output, err := exec.CommandContext(ctx, "az", "account", "show", "--subscription", row.Subscription, "--output", "json").Output()
		if err != nil || len(output) > 1<<20 {
			return nil, "service_auth"
		}
		var account resolveAzureAccount
		if json.Unmarshal(output, &account) != nil || account.ID != row.Subscription || !strings.EqualFold(account.Tenant, row.Tenant) || !strings.EqualFold(account.User.Name, row.Account) {
			return nil, "service_auth_context"
		}
	}
	result, err := resolveClient().Invoke(ctx, resolvetool.Request{Capability: "projects", StateDirectory: h.connectionBindingDir(row.ID), BindingsDirectory: h.connectionBindingDir(row.ID), Arguments: map[string]any{"service": row.Service}})
	if err != nil {
		return nil, "service_unavailable"
	}
	if result.Outcome != "completed" {
		return nil, resolveIssue(result)
	}
	var catalog struct {
		Projects []resolveMemberProject `json:"projects"`
	}
	if json.Unmarshal(result.Data, &catalog) != nil {
		return nil, "invalid_response"
	}
	if catalog.Projects == nil {
		catalog.Projects = []resolveMemberProject{}
	}
	return catalog.Projects, ""
}
func (s *Server) handleResolveConnectionProjects(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	h := s.sdkChats
	scope, err := h.accountScope()
	if err != nil {
		http.Error(w, "Account unavailable", 503)
		return
	}
	h.mu.Lock()
	rows, err := h.readExecutionConnectionsLocked()
	i := slices.IndexFunc(rows, func(c executionConnection) bool {
		return c.ID == r.PathValue("id") && c.Scope == scope && !c.Disconnected
	})
	if err != nil || i < 0 {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	row := rows[i]
	h.mu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 55*time.Second)
	defer cancel()
	projects, issue := h.connectionProjects(ctx, row)
	if issue != "" {
		writeSDKJSON(w, 503, map[string]string{"code": issue, "message": resolveConnectionRecovery(row, issue)})
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	rows, err = h.readExecutionConnectionsLocked()
	i = slices.IndexFunc(rows, func(c executionConnection) bool {
		return c.ID == row.ID && c.Scope == scope && !c.Disconnected && c.Revision == row.Revision
	})
	if err != nil || i < 0 {
		http.Error(w, "Connection changed; refresh", 409)
		return
	}
	writeSDKJSON(w, 200, map[string]any{"revision": row.Revision, "projects": projects})
}

// Choose a member project for future Work, using existing project policy. Old
// Work/default overrides are never rewritten. Recheck membership before saving.
func (s *Server) handleResolveProjectSelection(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		ExpectedRevision int    `json:"expectedRevision"`
		ChisoProjectID   string `json:"chisoProjectId"`
		ProjectID        string `json:"projectId"`
		ExpectedVersion  int    `json:"expectedVersion"`
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	d.DisallowUnknownFields()
	if d.Decode(&req) != nil || req.ChisoProjectID == "" || req.ProjectID == "" {
		http.Error(w, "Choose a project", 400)
		return
	}
	h := s.sdkChats
	scope, err := h.accountScope()
	if err != nil {
		http.Error(w, "Account unavailable", 503)
		return
	}
	h.mu.Lock()
	rows, err := h.readExecutionConnectionsLocked()
	i := slices.IndexFunc(rows, func(c executionConnection) bool {
		return c.ID == r.PathValue("id") && c.Scope == scope && !c.Disconnected && c.Revision == req.ExpectedRevision
	})
	if err != nil || i < 0 {
		h.mu.Unlock()
		http.Error(w, "Connection changed; refresh", 409)
		return
	}
	row := rows[i]
	h.mu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 55*time.Second)
	defer cancel()
	projects, issue := h.connectionProjects(ctx, row)
	if issue != "" {
		writeSDKJSON(w, 503, map[string]string{"code": issue, "message": resolveConnectionRecovery(row, issue)})
		return
	}
	if !slices.ContainsFunc(projects, func(p resolveMemberProject) bool { return p.ID == req.ProjectID && !p.Archived }) {
		http.Error(w, "Choose an accessible project", 409)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	rows, err = h.readExecutionConnectionsLocked()
	if err != nil || !slices.ContainsFunc(rows, func(c executionConnection) bool {
		return c.ID == row.ID && c.Scope == scope && !c.Disconnected && c.Revision == req.ExpectedRevision
	}) {
		http.Error(w, "Connection changed; refresh", 409)
		return
	}
	project := h.projects[req.ChisoProjectID]
	if project == nil {
		http.NotFound(w, r)
		return
	}
	version := project.WorkControlVersion
	if version == 0 {
		version = 1
	}
	if version != req.ExpectedVersion {
		http.Error(w, "Project changed; refresh", 409)
		return
	}
	policy := project.WorkResolveExecution
	if policy == nil && project.WorkExecution != nil && project.WorkExecution.Target == "resolve" {
		policy = project.WorkExecution
	}
	allowed := []string{"submit", "upload"}
	if policy != nil {
		allowed = slices.Clone(policy.Allowed)
	}
	execution := &sdkWorkExecution{Target: "resolve", ConnectionID: row.ID, Service: row.Service, ProjectID: req.ProjectID, Allowed: allowed}
	if validateWorkExecution(execution) != nil {
		http.Error(w, "Project policy unavailable", 409)
		return
	}
	previous := *project
	project.WorkResolveExecution = cloneWorkExecution(execution)
	project.WorkExecution = cloneWorkExecution(execution)
	project.WorkControlVersion = version + 1
	if h.saveProjectsLocked() != nil {
		*project = previous
		http.Error(w, "Could not save project", 500)
		return
	}
	s.wakeWork()
	writeSDKJSON(w, 200, project)
}
