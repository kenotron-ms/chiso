package server

import (
	"testing"

	"github.com/kenotron-ms/chiso/internal/config"
)

func TestMemoryProcessorCapabilitySupportsAllDefaultHarnesses(t *testing.T) {
	supported := []struct {
		harness  string
		provider string
	}{
		{"codex", "openai"},
		{"claude", "anthropic"},
		{"copilot", "github"},
		{"antigravity", "configured"},
		{"opencode", "configured"},
		{"pi", "configured"},
		{"deepseek", "configured"},
		{"amplifier-unified", "configured"},
	}
	for _, tc := range supported {
		if err := memoryProcessorCapability(memoryProcessorSelection{Harness: tc.harness, Provider: tc.provider}); err != nil {
			t.Errorf("memoryProcessorCapability(%s, %s) returned unexpected error: %v", tc.harness, tc.provider, err)
		}
	}

	// Every library agent must be qualified with its default selection.
	for _, agent := range libraryAgents {
		s := &Server{cfg: config.Config{AI: config.AIConfig{DefaultHarness: agent.ID}}}
		sel := s.memoryDefaultSelection()
		if err := memoryProcessorCapability(sel); err != nil {
			t.Errorf("default selection for library agent %q (%+v) was rejected: %v", agent.ID, sel, err)
		}
	}

	// Legacy "amplifier" default maps to "amplifier-unified" and preserves saved defaults.
	s := &Server{cfg: config.Config{AI: config.AIConfig{
		DefaultHarness: "amplifier",
		HarnessDefaults: map[string]config.AIHarnessDefault{
			"amplifier-unified": {Model: "claude-sonnet", Effort: "medium"},
		},
	}}}
	sel := s.memoryDefaultSelection()
	if sel.Harness != "amplifier-unified" || sel.Provider != "configured" || sel.Model != "claude-sonnet" || sel.Effort != "medium" {
		t.Fatalf("unexpected amplifier selection: %+v", sel)
	}
	if err := memoryProcessorCapability(sel); err != nil {
		t.Fatalf("amplifier default selection rejected: %v", err)
	}

	// Mismatched providers and unknown harnesses remain rejected.
	if err := memoryProcessorCapability(memoryProcessorSelection{Harness: "copilot", Provider: "openai"}); err == nil {
		t.Error("expected error for mismatched copilot provider")
	}
	if err := memoryProcessorCapability(memoryProcessorSelection{Harness: "antigravity", Provider: "openai"}); err == nil {
		t.Error("expected error for mismatched antigravity provider")
	}
	if err := memoryProcessorCapability(memoryProcessorSelection{Harness: "unknown", Provider: "configured"}); err == nil {
		t.Error("expected error for unknown harness")
	}
}
