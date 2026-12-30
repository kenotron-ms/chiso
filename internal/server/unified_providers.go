package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/secretfile"
)

// Only the fields needed by the picker cross the browser boundary. Unified's
// state also contains unrelated chats, credentials metadata and diagnostics.
type unifiedProvider struct {
	ID      string   `json:"id"`
	Module  string   `json:"module"`
	Default string   `json:"model"`
	Models  []string `json:"models"`
}
type unifiedModels struct{ Models []struct{ ID string } }
type unifiedProviderState struct {
	Setup struct {
		Providers []struct {
			ID, Module, SharedCatalogKey string
			Enabled                      *bool
			Config                       struct {
				Default string `json:"default_model"`
				Model   string
			}
		}
		ProviderCatalogs map[string]unifiedModels
	}
	ModelCatalogs     map[string]unifiedModels
	ManagementResults map[string]struct {
		Phase string
		Error any
	}
}

func (s unifiedProviderState) rows() []unifiedProvider {
	rows := []unifiedProvider{}
	for _, v := range s.Setup.Providers {
		// Unified preserves a disabled row when removing a scoped connection.
		if v.Enabled != nil && !*v.Enabled {
			continue
		}
		row := unifiedProvider{ID: v.ID, Module: v.Module, Default: v.Config.Default, Models: []string{}}
		if row.Default == "" {
			row.Default = v.Config.Model
		}
		catalog, ok := s.ModelCatalogs[v.SharedCatalogKey]
		if !ok {
			catalog = s.Setup.ProviderCatalogs[v.ID]
		}
		for _, m := range catalog.Models {
			if m.ID != "" {
				row.Models = append(row.Models, m.ID)
			}
		}
		rows = append(rows, row)
	}
	return rows
}

type unifiedProviderCommand struct {
	Action, ID, Module, APIKey, BaseURL, Model, ExpectedModel, Host string
}

var unifiedConnectionID = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$")

func (c unifiedProviderCommand) args(rows []unifiedProvider) (map[string]any, error) {
	args := map[string]any{"id": c.ID, "scope": "global"}
	i := slices.IndexFunc(rows, func(p unifiedProvider) bool { return p.ID == c.ID })
	if c.Action == "providers.list" {
		return map[string]any{}, nil
	}
	if c.Action == "providers.save" {
		if i >= 0 || !unifiedConnectionID.MatchString(c.ID) {
			return nil, errors.New("Choose a new connection ID")
		}
		if !slices.Contains([]string{"provider-openai", "provider-anthropic", "provider-chat-completions", "provider-gemini", "provider-ollama", "provider-vllm", "provider-github-copilot"}, c.Module) {
			return nil, errors.New("Choose a provider")
		}
		config := map[string]any{}
		if c.BaseURL != "" {
			u, err := url.Parse(c.BaseURL)
			if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(c.BaseURL, "$\r\n{}`") || u.Scheme != "https" && u.Scheme != "http" {
				return nil, errors.New("Check the base URL")
			}
			config["base_url"] = c.BaseURL
			// A custom host must not inherit a global provider credential.
			if c.APIKey == "" {
				c.APIKey = "chiso-local-no-key"
			}
		}
		if c.APIKey != "" {
			args["apiKey"] = c.APIKey
		}
		if c.Model != "" {
			config["default_model"] = c.Model
		}
		args["module"] = c.Module
		args["config"] = config
		return args, nil
	}
	if i < 0 || rows[i].Module != c.Module {
		return nil, errors.New("Refresh providers")
	}
	switch c.Action {
	case "providers.models":
		return map[string]any{"id": c.ID, "refresh": true}, nil
	case "providers.finishSetup":
		if c.ExpectedModel != rows[i].Default || c.Model == "" || len(c.Model) > 200 {
			return nil, errors.New("Check the selected model")
		}
		args["expectedModel"] = c.ExpectedModel
		args["model"] = c.Model
	case "providers.remove":
	default:
		return nil, errors.New("Unknown provider action")
	}
	return args, nil
}

type unifiedProviderClient struct {
	client         *http.Client
	address, token string
}

func (u unifiedProviderClient) request(ctx context.Context, method, path string, body any, result any) error {
	var data []byte
	if body != nil {
		data, _ = json.Marshal(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u.address+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+u.token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Amplifier-State-Transport", "delta-v1")
	res, err := u.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 && res.StatusCode != 202 {
		return errors.New("Unified declined the request")
	}
	return json.NewDecoder(io.LimitReader(res.Body, 32<<20)).Decode(result)
}
func (u unifiedProviderClient) state(ctx context.Context) (unifiedProviderState, error) {
	var response struct {
		unifiedProviderState
		State *unifiedProviderState
	}
	err := u.request(ctx, "GET", "/api/state", nil, &response)
	if response.State != nil {
		return *response.State, err
	}
	return response.unifiedProviderState, err
}

func (s *Server) handleUnifiedProviders(w http.ResponseWriter, r *http.Request) {
	if !s.connectionRequestMutation(w, r) {
		return
	}
	var c unifiedProviderCommand
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&c) != nil {
		writeAIError(w, 400, "Check provider settings")
		return
	}
	unifiedSettingsMu.Lock()
	endpoint, err := unifiedConnection()
	var token string
	if err == nil {
		token, err = secretfile.New(endpoint.TokenFile).Load()
	}
	unifiedSettingsMu.Unlock()
	if err != nil || token == "" {
		writeAIError(w, 409, "Connect Amplifier Unified first")
		return
	}
	host := runtimeIdentityDigest([]any{endpoint.URL, token})
	if c.Action != "providers.list" && c.Host != host {
		writeAIError(w, 409, "Refresh the Unified connection")
		return
	}
	client, err := endpoint.client(40 * time.Second)
	if err != nil {
		writeAIError(w, 502, "Check the Unified connection")
		return
	}
	defer client.CloseIdleConnections()
	u := unifiedProviderClient{client, endpoint.URL, token}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	var state unifiedProviderState
	if c.Action != "providers.list" {
		state, err = u.state(ctx)
		if err != nil {
			writeAIError(w, 502, "Cannot read Unified providers")
			return
		}
	}
	args, err := c.args(state.rows())
	if err != nil {
		writeAIError(w, 400, err.Error())
		return
	}
	id := "chiso-provider-" + sdkID()
	var receipt struct {
		Accepted    bool
		OperationID string
	}
	err = u.request(ctx, "POST", "/api/actions", map[string]any{"action": c.Action, "args": args, "id": id}, &receipt)
	if err != nil || !receipt.Accepted {
		writeAIError(w, 502, "Check the connection in Amplifier Unified")
		return
	}
	// Acceptance starts a management operation. Never resubmit to poll it.
	for {
		state, err = u.state(ctx)
		if err != nil {
			writeAIError(w, 502, "Refresh Unified providers to check the result")
			return
		}
		status := state.ManagementResults[receipt.OperationID]
		if status.Error != nil || status.Phase == "error" || status.Phase == "failed" {
			writeAIError(w, 422, "Check provider settings in Amplifier Unified")
			return
		}
		if status.Phase == "ready" || receipt.OperationID == "" {
			break
		}
		select {
		case <-ctx.Done():
			writeAIError(w, 504, "Refresh Unified providers to check the result")
			return
		case <-time.After(400 * time.Millisecond):
		}
	}
	rows := state.rows()
	i := slices.IndexFunc(rows, func(p unifiedProvider) bool { return p.ID == c.ID })
	if c.Action == "providers.remove" && i >= 0 || c.Action == "providers.save" && (i < 0 || rows[i].Module != c.Module) || c.Action == "providers.finishSetup" && (i < 0 || rows[i].Default != c.Model) {
		writeAIError(w, 409, "Change not confirmed by Unified")
		return
	}
	if c.Action == "providers.models" && (i < 0 || len(rows[i].Models) == 0) {
		writeAIError(w, 422, "No models returned by Unified")
		return
	}
	if c.Action != "providers.list" {
		s.sdkChats.reads.invalidate()
	}
	writeUnifiedJSON(w, 200, map[string]any{"providers": rows, "host": host})
}
