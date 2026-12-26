package server

import (
	"context"
	"fmt"
	"runtime"
	"strings"

	"github.com/kenotron-ms/chiso/internal/identity"
)

type libraryRecoveryAction struct {
	Kind  string `json:"kind"`
	Label string `json:"label"`
}
type libraryRecovery struct {
	Code    string                  `json:"code"`
	Title   string                  `json:"title"`
	Message string                  `json:"message"`
	Actions []libraryRecoveryAction `json:"actions"`
}

func libraryRuntimeDependencyFailure(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "node-addon-require-builtin") || strings.Contains(message, "required native runtime component") || strings.Contains(message, "runtime is stopped") || strings.Contains(message, "sidecar")
}

func libraryRecoveryFor(a *libraryAgent, favorite *libraryFavorite) *libraryRecovery {
	action := func(kind, label string) libraryRecoveryAction { return libraryRecoveryAction{kind, label} }
	panel := func(code, title, message string, actions ...libraryRecoveryAction) *libraryRecovery {
		return &libraryRecovery{code, title, message, actions}
	}
	if a.ID == "crush" && a.Enabled && !a.Ready && !a.Checking {
		return panel("provider-required", "Provider setup", "Add an API key in Providers", action("refresh", "Check connection"))
	}
	op := a.Operation
	if libraryOperationPending(op) && !op.AuthConfirmed {
		if op.State == "uncertain" {
			if libraryAuthInterrupted(a.ID, op) {
				return panel("sign-in-interrupted", "Sign-in interrupted", "Start a new sign-in", action("restart-auth", "Start sign-in again"))
			}
			if !op.CommandRequested && !op.admitting {
				return panel("setup-not-started", "Setup couldn’t start", "The command was not started. You can safely try this setup again.", action("retry-setup", "Try setup again"), action("refresh", "Check status"))
			}
			r := panel("setup-uncertain", "Reconnect to your setup", "Chiso is keeping the original setup. Check its status instead of starting another copy.", action("refresh", "Check status"))
			if op.Workspace != "" && op.Pane > 0 && !strings.Contains(op.Error, "daemon changed") {
				r.Actions = append(r.Actions, action("reconnect", "Reconnect terminal"))
			}
			return r
		}
		return nil // Live official prompts are the action, not an error panel.
	}
	if a.Uncertainty != "" || a.Installation == "unknown" {
		return panel("unconfirmed", "Installation needs checking", "Chiso couldn’t confirm access to this agent’s files. Check access to the installation, then check again.", action("refresh", "Check again"))
	}
	if a.ID == "amplifier-unified" && !a.Ready && !a.Checking {
		settings, err := readUnifiedSettings()
		failedSetup := op != nil && op.State == "failed" && a.errorLayer == "operation"
		if err == nil && settings.Mode == "existing" && (failedSetup || a.Enabled && !a.CheckedAt.IsZero() || a.errorLayer == "connection") {
			return panel("host-unavailable", "Amplifier isn’t connected", "Check the host address and token, or try the connection again.", action("connection", "Connection settings"), action("refresh", "Check connection"))
		}
		if (err != nil || settings.Mode == "local") && (identity.Getenv("MUXTERM_DEV_INSTANCE") == "1" || runtime.GOOS != "linux" && runtime.GOOS != "darwin") && (a.Installation == "absent" || failedSetup || a.Enabled && !a.CheckedAt.IsZero()) {
			return panel("connect-host", "Connect your Amplifier host", "Local host setup isn’t available in this instance. You can connect to an existing Amplifier host.", action("connection", "Connection settings"))
		}
	}
	if a.ID == "amplifier-unified" && a.discoveryError != nil {
		return panel("host-models-unavailable", "Amplifier models aren’t available", "Check the host connection and its provider configuration, then load the models again.", action("connection", "Connection settings"), action("refresh", "Retry models"))
	}
	if favorite != nil && favorite.Harness == a.ID && favorite.State == "failed" {
		if libraryRuntimeDependencyFailure(a.discoveryError) {
			return panel("runtime-unavailable", "Repair the agent connection", "Your previous default is unchanged. Repair the runtime before finishing this setup.", action("repair-runtime", "Repair runtime"), action("refresh", "Check again"))
		}
		if a.ID == "amplifier-unified" && !a.Ready {
			return panel("host-unavailable", "Amplifier isn’t connected", "Your previous default is unchanged. Check the host address and token before trying again.", action("connection", "Connection settings"), action("favorite", "Try setup again"))
		}
		if a.Installation == "present" && a.Enabled && a.Ready {
			return panel("default-not-saved", "Your previous default is unchanged", "This agent is ready. You can try making it the default again.", action("favorite", "Make default"))
		}
		r := panel("default-setup-failed", "Default setup didn’t finish", "Your previous default is still selected. Continue setup to make this agent ready.", action("favorite", "Try setup again"))
		if op != nil && op.OutputAvailable {
			r.Actions = append(r.Actions, action("output", "View setup output"))
		}
		return r
	}
	if op != nil && op.State == "failed" && a.errorLayer == "operation" {
		kind, label, title := "enable", "Finish setup", "Setup didn’t finish"
		switch op.Kind {
		case "install":
			kind, label, title = "install", "Retry install", "Installation didn’t finish"
			if a.Installation == "present" {
				kind, label = "reinstall", "Reinstall"
			}
		case "reinstall":
			kind, label, title = "reinstall", "Retry reinstall", "Reinstallation didn’t finish"
		case "update":
			kind, label, title = "update", "Retry update", "Update didn’t finish"
		}
		message := "Try again, or review the setup output to see what needs attention."
		if op.ExitCode != nil && (*op.ExitCode == 130 || *op.ExitCode == 143) {
			title = "Setup was cancelled"
			message = "Your existing settings are kept. Continue setup when you’re ready."
		}
		retry := action(kind, label)
		if a.ID == "codex" && op.Kind == "update" {
			message = "Review the setup output, then refresh Codex to establish a compatible update before trying again."
			retry = action("refresh", "Refresh Codex")
		}
		r := panel("setup-failed", title, message, retry)
		if op.OutputAvailable {
			r.Actions = append(r.Actions, action("output", "View setup output"))
		}
		return r
	}
	if a.ID == "amplifier-unified" {
		if a.Installation == "absent" && (identity.Getenv("MUXTERM_DEV_INSTANCE") == "1" || runtime.GOOS != "linux" && runtime.GOOS != "darwin") {
			return panel("connect-host", "Connect your Amplifier host", "Local host installation isn’t available in this instance. You can connect to an existing Amplifier host.", action("connection", "Connection settings"))
		}
		if a.errorLayer == "connection" || a.Enabled && !a.Ready && !a.CheckedAt.IsZero() && !a.Checking {
			return panel("host-unavailable", "Amplifier isn’t connected", "Check the host address and token, or try the connection again.", action("connection", "Connection settings"), action("refresh", "Check connection"))
		}
	}
	if a.Installation == "absent" || !a.Enabled {
		return nil
	}
	if a.discoveryError != nil {
		message := strings.ToLower(a.discoveryError.Error())
		if libraryRuntimeDependencyFailure(a.discoveryError) {
			return panel("runtime-unavailable", "Repair the agent connection", "A required runtime component couldn’t start. Repair reconnects the runtime only when its active work is finished.", action("repair-runtime", "Repair runtime"), action("refresh", "Check again"))
		}
		if strings.Contains(message, "auth") || strings.Contains(message, "credential") || strings.Contains(message, "api key") || strings.Contains(message, "sign in") {
			return panel("sign-in", "Finish setting up this agent", "The provider needs your attention before this agent can be used.", action("enable", "Finish setup"), action("refresh", "Check again"))
		}
		return panel("discovery-failed", "The agent couldn’t load its models", "Check the connection again. If this installation is damaged, you can reinstall it.", action("refresh", "Try again"), action("reinstall", "Reinstall"))
	}
	if a.errorLayer == "runtime" {
		return panel("runtime-failed", "The agent needs attention", "The agent reported a problem while working. Check its connection or finish its setup before trying again.", action("refresh", "Check again"), action("setup", "Finish setup"))
	}
	if !a.Ready && !a.Checking && !a.CheckedAt.IsZero() {
		return panel("setup-required", "Finish setting up this agent", "Continue the provider’s setup to make this agent available.", action("enable", "Finish setup"), action("refresh", "Check again"))
	}
	return nil
}

// Keep the uncertain attempt and its receipt identity. This is an explicit new
// authentication attempt, never a replay of input sent to the old terminal.
func (s *Server) restartLibraryAuth(ctx context.Context, id, operation string) error {
	l := s.agentLibrary
	l.mu.Lock()
	a := l.records[id]
	op := a.Operation
	if op == nil || op.ID != operation || !libraryAuthInterrupted(id, op) || !a.Enabled || a.Installation != "present" {
		l.mu.Unlock()
		return fmt.Errorf("Check the existing sign-in status")
	}
	// Archive before replacing the current handle; do not invent an exit code.
	if err := saveLibraryOperation(op.ID, op); err != nil {
		l.mu.Unlock()
		return fmt.Errorf("Couldn’t preserve the previous sign-in")
	}
	previous := op.State
	op.State = "interrupted"
	if err := saveLibraryOperation(id, op); err != nil {
		op.State = previous
		l.mu.Unlock()
		return fmt.Errorf("Couldn’t save sign-in status")
	}
	l.mu.Unlock()
	s.startLibraryOperation(ctx, id, "auth")
	return nil
}

// Only an operation whose command was never dispatched may be replaced without
// an exit receipt. A lost acknowledgement after dispatch always keeps its handle.
func (s *Server) retryLibrarySetup(ctx context.Context, id, operation string) error {
	l := s.agentLibrary
	l.favoriteMu.Lock()
	l.mu.Lock()
	a := l.records[id]
	op := a.Operation
	if op == nil || op.ID != operation || op.CommandRequested || op.admitting || op.State != "uncertain" {
		l.mu.Unlock()
		l.favoriteMu.Unlock()
		return fmt.Errorf("Check the existing setup before trying again")
	}
	kind := op.Kind
	l.mu.Unlock()
	if (kind == "update" || kind == "reinstall") && s.libraryHasActiveChats(id) {
		l.favoriteMu.Unlock()
		return fmt.Errorf("Finish active agent work before changing this installation")
	}
	l.mu.Lock()
	if a.Operation != op || op.CommandRequested || op.admitting {
		l.mu.Unlock()
		l.favoriteMu.Unlock()
		return fmt.Errorf("The setup changed; check its status again")
	}
	before := op.State
	op.State = "cancelled"
	if err := saveLibraryOperation(id, op); err != nil {
		op.State = before
		l.mu.Unlock()
		l.favoriteMu.Unlock()
		return fmt.Errorf("Could not save the setup outcome; check access to Chiso’s data")
	}
	wantDefault := l.favorite != nil && l.favorite.Harness == id && l.favorite.State == "running"
	if wantDefault {
		l.favorite.State = "failed"
		l.favorite.Error = "Setup was not started"
		_ = l.saveFavoriteLocked()
	}
	l.mu.Unlock()
	l.favoriteMu.Unlock()
	if wantDefault {
		return s.startLibraryFavorite(id)
	}
	if kind == "auth" {
		s.prepareLibraryAgent(ctx, id)
	} else {
		s.startLibraryOperation(ctx, id, kind)
	}
	return nil
}
