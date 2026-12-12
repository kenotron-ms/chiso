package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"

	"github.com/kenotron-ms/chiso/internal/config"
)

type workHarnessOption struct {
	Harness  string `json:"harness"`
	Provider string `json:"provider"`
}

// A saved choice stays valid when its runtime is temporarily unavailable.
// Dispatch reports that condition instead of silently choosing another agent.
func validWorkHarness(harness string) bool {
	return harness == "" || slices.Contains([]string{"codex", "claude", "copilot", "amplifier", "amplifier-unified", "pi", "opencode", "deepseek", "antigravity"}, harness)
}

type workModelOption struct {
	ID            string   `json:"id"`
	Unlisted      bool     `json:"unlisted"`
	Efforts       []string `json:"efforts"`
	DefaultEffort string   `json:"defaultEffort"`
}

type workCatalog struct {
	NativeGoal       *bool             `json:"nativeGoal,omitempty"`
	NativeGoalReason string            `json:"nativeGoalReason,omitempty"`
	Bundle           string            `json:"bundle"`
	Provider         string            `json:"provider"`
	Model            string            `json:"model"`
	Effort           string            `json:"effort"`
	DefaultModel     string            `json:"defaultModel"`
	Bundles          []string          `json:"bundles"`
	Providers        []string          `json:"providers"`
	Models           []workModelOption `json:"models"`
}

// Work starts from the available New Chat configurations and requires a
// supported goal lifecycle before reserving a dispatch.
func (s *Server) workHarnessOptions(ctx context.Context) ([]workHarnessOption, error) {
	request := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/sdk-chats/start-options", nil)
	response := httptest.NewRecorder()
	s.handleSDKChatStartOptions(response, request)
	if response.Code != http.StatusOK {
		return nil, fmt.Errorf("worker harness discovery: %s", strings.TrimSpace(response.Body.String()))
	}
	var options []workHarnessOption
	if err := json.Unmarshal(response.Body.Bytes(), &options); err != nil {
		return nil, fmt.Errorf("worker harness discovery: %w", err)
	}
	options = slices.DeleteFunc(options, func(option workHarnessOption) bool { return !supportsWorkGoalControl(option.Harness) })
	return options, nil
}

func supportsWorkGoalControl(harness string) bool {
	return supportsNativeGoalControl(harness)
}

func (s *Server) workModelCatalog(ctx context.Context, harness, provider, bundle, projectPath, model string) (workCatalog, error) {
	query := url.Values{"harness": {harness}, "projectPath": {projectPath}}
	if model != "" && hasModelScopedEfforts(harness) {
		query.Set("model", model)
	}
	if provider != "" {
		query.Set("provider", provider)
	}
	if bundle != "" {
		query.Set("bundle", bundle)
	}
	request := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/sdk-chats/catalog?"+query.Encode(), nil)
	response := httptest.NewRecorder()
	s.serveSDKChatCatalog(response, request, harness == "amplifier")
	if response.Code != http.StatusOK {
		return workCatalog{}, errors.New(strings.TrimSpace(response.Body.String()))
	}
	var catalog workCatalog
	if err := json.Unmarshal(response.Body.Bytes(), &catalog); err != nil {
		return workCatalog{}, err
	}
	return catalog, nil
}

func (s *Server) aiHarnessDefault(harness string) config.AIHarnessDefault {
	s.cfgMu.RLock()
	defer s.cfgMu.RUnlock()
	return s.cfg.AI.HarnessDefaults[harness]
}

func (catalog workCatalog) validateSavedDefault(saved config.AIHarnessDefault) error {
	if saved.Provider != "" && catalog.Provider != saved.Provider {
		return fmt.Errorf("saved default provider %q is unavailable", saved.Provider)
	}
	for _, model := range catalog.Models {
		if model.ID != saved.Model || model.Unlisted {
			continue
		}
		if saved.Effort != "" && !slices.Contains(model.Efforts, saved.Effort) {
			return fmt.Errorf("saved reasoning effort %q is unavailable for %q", saved.Effort, saved.Model)
		}
		return nil
	}
	return fmt.Errorf("saved default model %q is unavailable", saved.Model)
}

func workCatalogConfig(option workHarnessOption, catalog workCatalog, saved config.AIHarnessDefault) (sdkWorkConfiguration, error) {
	config := sdkWorkConfiguration{Harness: option.Harness, Provider: option.Provider}
	if option.Harness == "amplifier-unified" && saved.Model == "" {
		// Unified resolves its default provider and model on the host, just
		// as it does for a chat started with "Harness default".
		if len(catalog.Providers) == 0 {
			return config, errors.New("Unified has no enabled chat provider")
		}
		return config, nil
	}
	if option.Harness == "amplifier" {
		config.Bundle = catalog.Bundle
		if catalog.Bundles != nil && !slices.Contains(catalog.Bundles, config.Bundle) {
			return config, errors.New("worker bundle is unavailable")
		}
		if catalog.Provider != "" {
			config.Provider = catalog.Provider
		}
		if catalog.Providers != nil && !slices.Contains(catalog.Providers, config.Provider) {
			return config, errors.New("worker provider is unavailable")
		}
	}
	if saved.Model != "" {
		if err := catalog.validateSavedDefault(saved); err != nil {
			return config, err
		}
		if saved.Provider != "" {
			config.Provider = saved.Provider
		}
		config.Model, config.Effort = saved.Model, saved.Effort
		return config, nil
	}
	if config.Model == "" {
		config.Model = catalog.Model
		if config.Model == "" {
			config.Model = catalog.DefaultModel
		}
		if config.Model == "" && len(catalog.Models) > 0 {
			config.Model = catalog.Models[0].ID
		}
	}
	if config.Model == "" {
		return config, fmt.Errorf("%s did not advertise an available model", option.Harness)
	}
	index := slices.IndexFunc(catalog.Models, func(model workModelOption) bool { return model.ID == config.Model })
	if index < 0 {
		return config, fmt.Errorf("model %q is unavailable for %s", config.Model, option.Harness)
	}
	model := catalog.Models[index]
	if config.Effort == "" {
		// Claude's SDK stream defaults to high when no effort is stored.
		if option.Harness == "claude" {
			config.Effort = "high"
		} else {
			config.Effort = model.DefaultEffort
		}
		if config.Effort == "" && slices.Contains(model.Efforts, "medium") {
			config.Effort = "medium"
		}
	}
	if config.Effort != "" && !slices.Contains(model.Efforts, config.Effort) {
		return config, fmt.Errorf("reasoning effort %q is unavailable for model %q", config.Effort, config.Model)
	}
	return config, nil
}

func (s *Server) workDefaultHarness() string {
	s.cfgMu.RLock()
	defer s.cfgMu.RUnlock()
	if s.cfg.AI.DefaultHarness == "" {
		return "antigravity"
	}
	return s.cfg.AI.DefaultHarness
}

func (s *Server) selectWorkConfiguration(ctx context.Context, chosen, projectPath string) (sdkWorkConfiguration, error) {
	if !supportsNativeGoalControl(chosen) {
		return sdkWorkConfiguration{}, fmt.Errorf("selected Work harness %q cannot execute native goals: %s", chosen, goalCapabilityGap(chosen))
	}
	if chosen == "amplifier-unified" {
		settings := unifiedStatus()
		if !settings.SessionMCPLocal || !settings.SessionMCP {
			return sdkWorkConfiguration{}, errors.New("Amplifier Unified Work requires enabled session tools on its loopback native host; preserve the selected harness and enable its tools before retrying")
		}
	}
	options, err := s.workHarnessOptions(ctx)
	if err != nil {
		return sdkWorkConfiguration{}, err
	}
	// Legacy Work retains its filed harness and its existing native goal path.
	if chosen == "amplifier" && supportsWorkGoalControl(chosen) && s.eligibleNewChatHarness(ctx, chosen) {
		options = append(options, workHarnessOption{Harness: chosen, Provider: "configured"})
	}
	index := slices.IndexFunc(options, func(option workHarnessOption) bool { return option.Harness == chosen })
	if index < 0 {
		return sdkWorkConfiguration{}, fmt.Errorf("selected Work harness %q is unavailable or lacks a safe Work goal path; install or qualify that harness, then retry this Work item", chosen)
	}
	option := options[index]
	saved := s.aiHarnessDefault(chosen)
	provider := option.Provider
	if saved.Model != "" && saved.Provider != "" {
		provider = saved.Provider
	}
	catalog, err := s.workModelCatalog(ctx, chosen, provider, "", projectPath, saved.Model)
	if err != nil {
		return sdkWorkConfiguration{}, fmt.Errorf("selected Work harness %q has no available configuration: %w; fix its setup, then retry", chosen, err)
	}
	if chosen == "opencode" && (catalog.NativeGoal == nil || !*catalog.NativeGoal) {
		return sdkWorkConfiguration{}, fmt.Errorf("selected OpenCode runtime cannot execute native goals: %s; ordinary chat remains available and the selected harness was preserved", catalog.NativeGoalReason)
	}
	selected, err := workCatalogConfig(option, catalog, saved)
	if err != nil {
		return sdkWorkConfiguration{}, fmt.Errorf("selected Work harness %q has incompatible settings: %w; update its model settings, then retry", chosen, err)
	}
	return selected, nil
}
