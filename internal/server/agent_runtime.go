package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/agentproc"
	"github.com/kenotron-ms/chiso/internal/identity"
)

var managedChatHarnesses = []string{
	"codex", "claude", "copilot", "amplifier", "pi", "opencode", "deepseek",
	"antigravity", "amplifier-unified", "crush",
}

func managedChatHarness(harness string) bool {
	for _, name := range managedChatHarnesses {
		if name == harness {
			return true
		}
	}
	return false
}

// The executable identity is checked before every chat start or resume. It
// catches a new user-level install and an in-place update without asking the
// browser or a terminal command to report whether an installer succeeded.
func sdkRuntimeFingerprint(harness string) sdkRuntimeIdentity {
	return sdkRuntimeObservedIdentity(context.Background(), harness, false)
}

func sdkRuntimeAdmissionIdentity(harness string) sdkRuntimeIdentity {
	return sdkRuntimeAdmissionIdentityContext(context.Background(), harness)
}

func sdkRuntimeAdmissionIdentityContext(ctx context.Context, harness string) sdkRuntimeIdentity {
	return sdkRuntimeObservedIdentity(ctx, harness, true)
}

func sdkRuntimeObservedIdentity(ctx context.Context, harness string, freshNative bool) sdkRuntimeIdentity {
	identity := sdkRuntimeIdentity{SessionBound: harness == "codex"}
	var observationErr error
	if harness == "codex" {
		var scope *nativeAuthInspectionScope
		ctx, scope = nativeAuthInspectionScopeFor(ctx)
		defer func() {
			if !identity.Known && (identity.Executable == "" || !errors.Is(observationErr, errNativeAuthCachedUnavailable)) {
				publishNativeAuthUnavailable(ctx, scope.sequence, "", "")
			}
		}()
	}
	path := sdkRuntimeExecutablePath(harness)
	if path == "" {
		// A retained remote Unified connection is a complete bridge launch;
		// it deliberately does not require this computer to own its host CLI.
		if harness == "amplifier-unified" {
			settings, readErr := readUnifiedSettings()
			if readErr == nil && settings.Mode == "existing" {
				identity.Executable = runtimeIdentityDigest("unified-remote-bridge")
			}
		}
	} else {
		info, err := os.Stat(path)
		if err == nil {
			target, resolveErr := filepath.EvalSymlinks(path)
			if resolveErr == nil {
				identity.Executable = runtimeIdentityDigest([]any{path, target, info.Mode().String(), info.Size(), info.ModTime().UnixNano(), libraryFileID(info)})
			}
		}
	}
	configuration, credentials, err := sdkRuntimeConfigIdentity(ctx, harness, freshNative)
	observationErr = err
	identity.Configuration, identity.Credentials = configuration, runtimeIdentityDigest([]any{credentials, sharedProviderKeys()})
	identity.Known = err == nil && identity.Executable != "" && configuration != "" && credentials != ""
	return identity
}

func sdkRuntimeExecutablePath(harness string) string {
	command := ""
	switch harness {
	case "crush":
		path, _ := os.Executable()
		return path
	case "codex", "claude":
		command, _ = sdkAgentExecutable(harness)
	case "copilot", "pi", "deepseek":
		command = map[string]string{"copilot": "copilot", "pi": "pi", "deepseek": "dsh"}[harness]
	case "opencode":
		command = identity.Getenv("MUXTERM_ACP_OPENCODE_COMMAND")
		if command == "" {
			home, _ := os.UserHomeDir()
			candidate := filepath.Join(home, ".opencode", "bin", "opencode")
			if _, err := os.Stat(candidate); err == nil {
				command = candidate
			} else {
				command = "opencode"
			}
		}
	case "antigravity":
		command = sdkACPExecutable(harness)
	case "amplifier":
		command = "amplifier"
	case "amplifier-unified":
		path, err := unifiedExecutable()
		if err != nil {
			return ""
		}
		return path
	default:
		return ""
	}
	path, err := sdkExecutablePath(command)
	if err != nil {
		return ""
	}
	return path
}

func sdkRuntimeFingerprints() map[string]sdkRuntimeIdentity {
	return sdkRuntimeFingerprintsContext(context.Background())
}

func sdkRuntimeFingerprintsContext(ctx context.Context) map[string]sdkRuntimeIdentity {
	versions := make(map[string]sdkRuntimeIdentity, len(managedChatHarnesses))
	for _, harness := range managedChatHarnesses {
		versions[harness] = sdkRuntimeObservedIdentity(ctx, harness, false)
	}
	return versions
}

// A terminal installer has no browser-owned completion signal. Watching the
// executable identity lets a successful install refresh an already-running
// sidecar without asking the user to scan or begin another chat. Two matching
// observations keep an in-progress replacement from being launched halfway
// through a write.
func (h *sdkChatHost) watchAgentInstalls(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	last := sdkRuntimeFingerprintsContext(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		current := sdkRuntimeFingerprintsContext(ctx)
		if ctx.Err() != nil {
			return
		}
		for _, harness := range managedChatHarnesses {
			if !current[harness].Known || current[harness] != last[harness] {
				continue
			}
			// A background writer must never queue behind an accepted native
			// receipt and thereby exclude Stop or follow-up steering readers.
			if !h.runtimeGate.TryLock() {
				continue
			}
			if !h.lifecycleMu.TryLock() {
				h.runtimeGate.Unlock()
				continue
			}
			h.mu.Lock()
			running := h.running && !h.manualStopped
			previous := h.sidecarVersions[harness]
			stale := previous != current[harness]
			amplifier := harness == "amplifier"
			if amplifier {
				running = h.ampSup != nil && !h.ampStopped
				previous = h.ampVersion
				stale = previous != current[harness]
			}
			h.mu.Unlock()
			// Credential readiness is enforced freshly at admission. It must
			// not churn an otherwise idle shared bridge in the background.
			launchChanged := previous.Executable != current[harness].Executable || previous.Configuration != "" && previous.Configuration != current[harness].Configuration
			if running && stale && launchChanged && len(h.activeRuntimeChats(amplifier)) == 0 {
				if amplifier {
					_ = h.ensureRuntimeLocked(harness, current)
				} else {
					checkCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
					busy, err := h.sharedBusy(checkCtx)
					cancel()
					if err == nil && len(busy) == 0 {
						_ = h.ensureRuntimeLocked(harness, current)
					}
				}
			}
			h.lifecycleMu.Unlock()
			h.runtimeGate.Unlock()
		}
		last = current
	}
}

func (h *sdkChatHost) activeRuntimeChats(amplifier bool) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var active []string
	for _, chat := range h.chats {
		if chat.Harness != "crush" && (chat.Harness == "amplifier") == amplifier && (chat.State == "working" || chat.State == "starting") {
			active = append(active, chat.ID)
		}
	}
	sort.Strings(active)
	return active
}

func (h *sdkChatHost) setRuntimeStopped(amplifier, stopped bool) {
	h.mu.Lock()
	if amplifier {
		h.ampStopped = stopped
	} else {
		h.manualStopped = stopped
	}
	h.mu.Unlock()
	h.reads.invalidate()
}

func (h *sdkChatHost) stopNode(force bool) error {
	h.mu.Lock()
	cmd, done := h.process, h.done
	h.mu.Unlock()
	if cmd == nil || cmd.Process == nil || done == nil {
		return nil
	}
	if force {
		if err := agentproc.KillRuntimeTree(cmd); err != nil {
			return err
		}
		<-done
		return nil
	}
	if err := cmd.Process.Signal(os.Interrupt); err != nil {
		select {
		case <-done:
			return nil
		default:
			return err
		}
	}
	select {
	case <-done:
		return nil
	case <-time.After(15 * time.Second):
		if err := cmd.Process.Kill(); err != nil {
			select {
			case <-done:
				return nil
			default:
				return err
			}
		}
		<-done
		return errors.New("shared chat runtime did not stop gracefully")
	}
}

func (h *sdkChatHost) sharedBusy(ctx context.Context) ([]string, error) {
	result, err := h.callNode(ctx, "runtime-busy", map[string]any{})
	if err != nil {
		return nil, err
	}
	var busy struct {
		SessionIDs []string `json:"sessionIds"`
	}
	if err := json.Unmarshal(result, &busy); err != nil {
		return nil, err
	}
	return busy.SessionIDs, nil
}

type agentRuntimeStatus struct {
	Harness          string   `json:"harness"`
	Scope            string   `json:"scope"`
	State            string   `json:"state"`
	ActiveChats      int      `json:"activeChats"`
	ActiveChatsExact bool     `json:"activeChatsExact"`
	ActiveChatIDs    []string `json:"activeChatIds"`
	InstanceID       string   `json:"instanceId,omitempty"`
	Health           string   `json:"health"`
	LifecycleSettled bool     `json:"lifecycleSettled"`
}

type agentRuntimeActionResult struct {
	agentRuntimeStatus
	PreviousInstanceID string `json:"previousInstanceId"`
	InterruptedChats   int    `json:"interruptedChats"`
	RecoveryMessage    string `json:"recoveryMessage,omitempty"`
}

func (h *sdkChatHost) runtimeStatus(harness string) agentRuntimeStatus {
	h.mu.Lock()
	defer h.mu.Unlock()
	status := agentRuntimeStatus{Harness: harness, Scope: "shared", State: "not-started", ActiveChatsExact: true, Health: "unknown"}
	if harness == "crush" {
		status.Scope = "embedded"
		status.InstanceID = fmt.Sprintf("embedded:%d", os.Getpid())
		if h.crush.Running() {
			status.State = "running"
			status.Health = "healthy"
		}
		for _, c := range h.chats {
			if c.Harness == "crush" && (c.State == "working" || c.State == "starting") {
				status.ActiveChatIDs = append(status.ActiveChatIDs, c.ID)
			}
		}
		status.ActiveChats = len(status.ActiveChatIDs)
		return status
	}
	if harness == "amplifier" {
		status.Scope = "amplifier"
		if h.ampStopped {
			status.State = "stopped"
		} else if h.ampSup != nil && h.ampSup.Running() {
			status.State = "running"
		}
	} else if h.manualStopped {
		status.State = "stopped"
	} else if h.running {
		status.State = "running"
	}
	// A stopped intent does not imply the previous ownership scope is empty.
	// Retain its identity until cleanup succeeds, including after leader exit.
	if harness != "amplifier" && h.process != nil && h.process.Process != nil {
		status.InstanceID = fmt.Sprintf("shared:%d:%s", h.process.Process.Pid, h.sidecarInstanceID)
	}
	for _, chat := range h.chats {
		if chat.Harness != "crush" && (chat.Harness == "amplifier") == (harness == "amplifier") && (chat.State == "working" || chat.State == "starting") {
			status.ActiveChats++
			status.ActiveChatIDs = append(status.ActiveChatIDs, chat.ID)
		}
	}
	sort.Strings(status.ActiveChatIDs)
	return status
}

func (h *sdkChatHost) runtimeStatuses(ctx context.Context) []agentRuntimeStatus {
	statuses := make([]agentRuntimeStatus, 0, len(managedChatHarnesses))
	for _, harness := range managedChatHarnesses {
		statuses = append(statuses, h.runtimeStatus(harness))
	}
	h.mu.Lock()
	running := h.running
	ownershipPending := h.process != nil
	h.mu.Unlock()
	if !running {
		for i := range statuses {
			if statuses[i].Scope == "shared" && (statuses[i].ActiveChats > 0 || ownershipPending) {
				statuses[i].ActiveChatsExact = false
			}
		}
		return statuses
	}
	busy, err := h.sharedBusy(ctx)
	if err != nil {
		for i := range statuses {
			if statuses[i].Scope == "shared" {
				statuses[i].ActiveChatsExact = false
			}
		}
		return statuses
	}
	ids := mergeRuntimeChatIDs(busy, h.activeRuntimeChats(false))
	for i := range statuses {
		if statuses[i].Scope == "shared" {
			statuses[i].ActiveChats = len(ids)
			statuses[i].ActiveChatIDs = ids
			if current := h.runtimeStatus(statuses[i].Harness); current.InstanceID == statuses[i].InstanceID && current.State == "running" {
				statuses[i].Health = "responsive"
			} else {
				statuses[i].ActiveChatsExact = false
			}
		}
	}
	return statuses
}

func (s *Server) handleAgentRuntimes(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 1500*time.Millisecond)
	defer cancel()
	// Never label an intermediate shutdown/startup gap as a settled empty
	// runtime. TryLock keeps status responsive during a stuck lifecycle action.
	settled := s.sdkChats.lifecycleMu.TryLock()
	if settled {
		defer s.sdkChats.lifecycleMu.Unlock()
	}
	statuses := s.sdkChats.runtimeStatuses(ctx)
	for i := range statuses {
		statuses[i].LifecycleSettled = settled
	}
	writeSDKJSON(w, http.StatusOK, map[string]any{"agents": statuses})
}

func (s *Server) handleAgentRuntimeAction(w http.ResponseWriter, r *http.Request) {
	// This header is written only with the completed response. Its absence on a
	// gateway error means the browser must reconcile rather than retry.
	w.Header().Set("X-Chiso-Runtime-Outcome", "failed")
	w.Header().Set("Cache-Control", "no-store")
	harness, action := r.PathValue("harness"), r.PathValue("action")
	force := action == "force-restart"
	var expectedInstanceID *string
	if harness == "crush" || !managedChatHarness(harness) || (action != "stop" && action != "restart" && !force) {
		http.Error(w, "unsupported agent runtime action", http.StatusBadRequest)
		return
	}
	if force {
		if !humanBrowserRequest(r) {
			http.Error(w, "force restart requires a human browser", http.StatusForbidden)
			return
		}
		var request struct {
			Confirmed          bool    `json:"confirmed"`
			ExpectedInstanceID *string `json:"expectedInstanceId"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&request) != nil || !request.Confirmed {
			http.Error(w, "force restart requires explicit confirmation", http.StatusBadRequest)
			return
		}
		expectedInstanceID = request.ExpectedInstanceID
		if harness != "amplifier" && expectedInstanceID == nil {
			http.Error(w, "Force restart requires a current runtime identity snapshot", http.StatusBadRequest)
			return
		}
	}
	// Validate the same executable prerequisite used by ensureRuntimeLocked
	// before interrupting any shared chat or stopping its runtime.
	if (action == "restart" || force) && (harness == "codex" || harness == "claude") {
		if _, err := sdkAgentExecutable(harness); err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
	}
	h := s.sdkChats
	// Native inspection must never hold the shared lifecycle or host locks.
	// The confirmed instance fence is still checked after acquiring them.
	var versions map[string]sdkRuntimeIdentity
	if action == "restart" || force {
		versions = sdkRuntimeFingerprintsContext(r.Context())
	}
	h.runtimeGate.Lock()
	defer h.runtimeGate.Unlock()
	h.lifecycleMu.Lock()
	defer h.lifecycleMu.Unlock()
	previousInstanceID := h.runtimeStatus(harness).InstanceID
	// A delayed confirmed request must not terminate a replacement which has
	// already recovered this shared runtime while the request waited for the gate.
	if force && expectedInstanceID != nil && previousInstanceID != *expectedInstanceID {
		http.Error(w, "The shared runtime changed since confirmation. Check its current status before another restart.", http.StatusConflict)
		return
	}
	amplifier := harness == "amplifier"
	active := h.activeRuntimeChats(amplifier)
	if len(active) > 0 && !force {
		verb := "stopping"
		if action == "restart" {
			verb = "restarting"
		}
		http.Error(w, fmt.Sprintf("Finish the active %s chat turns before %s this runtime: %s", map[bool]string{true: "Amplifier", false: "shared"}[amplifier], verb, strings.Join(active, ", ")), http.StatusConflict)
		return
	}
	busyStatusWarning := ""
	if !amplifier {
		h.mu.Lock()
		running := h.running
		h.mu.Unlock()
		if running {
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			busy, err := h.sharedBusy(ctx)
			cancel()
			if err != nil {
				if !force {
					http.Error(w, "Could not confirm that shared chats are idle: "+err.Error(), http.StatusBadGateway)
					return
				}
				busyStatusWarning = "The shared runtime did not report all active sessions. Known active chats were marked uncertain; inspect other chats before resending any input."
			} else {
				active = mergeRuntimeChatIDs(active, busy)
			}
			if len(busy) > 0 && !force {
				http.Error(w, "Finish the active shared chat turns before changing this runtime: "+strings.Join(busy, ", "), http.StatusConflict)
				return
			}
		}
	}
	interrupted := 0
	if force {
		interrupted = h.markRuntimeChatsUncertain(active, amplifier)
	}
	if amplifier {
		if action == "stop" {
			h.setRuntimeStopped(true, true)
			h.mu.Lock()
			sup := h.ampSup
			h.ampSup = nil
			h.mu.Unlock()
			if sup != nil {
				if err := sup.Close(); err != nil {
					http.Error(w, "Amplifier runtime could not stop: "+err.Error(), http.StatusBadGateway)
					return
				}
			}
		} else {
			h.setRuntimeStopped(true, true)
			h.mu.Lock()
			sup := h.ampSup
			h.ampSup = nil
			h.mu.Unlock()
			if sup != nil {
				if err := sup.Close(); err != nil {
					http.Error(w, "Amplifier runtime could not stop before restart: "+err.Error(), http.StatusBadGateway)
					return
				}
			}
			h.setRuntimeStopped(true, false)
			if err := h.ensureAmplifier(); err != nil {
				h.setRuntimeStopped(true, true)
				http.Error(w, "Amplifier runtime could not restart: "+err.Error(), http.StatusBadGateway)
				return
			}
		}
	} else {
		h.setRuntimeStopped(false, action != "restart" && !force)
		if action == "restart" || force {
			h.setRuntimeStopped(false, true)
		}
		if err := h.stopNode(force); err != nil {
			http.Error(w, "shared chat runtime could not stop: "+err.Error(), http.StatusBadGateway)
			return
		}
		if action == "restart" || force {
			h.setRuntimeStopped(false, false)
			// Explicit recovery starts the shared bridge independently of
			// selected-agent readiness. Every new native input still passes
			// fresh per-harness credential/configuration admission.
			if err := h.ensureRuntimeLocked("", versions); err != nil {
				h.setRuntimeStopped(false, true)
				http.Error(w, "shared chat runtime could not restart: "+err.Error(), http.StatusBadGateway)
				return
			}
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	status := h.runtimeStatus(harness)
	if force {
		w.Header().Set("X-Chiso-Runtime-Outcome", "restarted")
		recovery := "Affected chat history and Work ownership are preserved. Accepted input is not replayed; inspect each affected chat before deciding whether to resend."
		if busyStatusWarning != "" {
			recovery += " " + busyStatusWarning
		}
		writeSDKJSON(w, http.StatusOK, agentRuntimeActionResult{
			agentRuntimeStatus: status,
			InterruptedChats:   interrupted,
			PreviousInstanceID: previousInstanceID,
			RecoveryMessage:    recovery,
		})
		return
	}
	writeSDKJSON(w, http.StatusOK, status)
}

func mergeRuntimeChatIDs(existing, additional []string) []string {
	seen := make(map[string]struct{}, len(existing)+len(additional))
	merged := make([]string, 0, len(existing)+len(additional))
	for _, id := range append(existing, additional...) {
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		merged = append(merged, id)
	}
	sort.Strings(merged)
	return merged
}

func (h *sdkChatHost) markRuntimeChatsUncertain(ids []string, amplifier bool) int {
	marked := 0
	message := "The chat runtime was force-restarted. The accepted input may have reached the agent but was not replayed; inspect the saved transcript and decide whether to send another message."
	for _, id := range ids {
		h.mu.Lock()
		chat := h.chats[id]
		eligible := chat != nil && (chat.Harness == "amplifier") == amplifier
		h.mu.Unlock()
		if eligible {
			h.appendEvent(sdkEvent{SessionID: id, Type: "session.uncertain", Message: message})
			marked++
		}
	}
	return marked
}

// No diagnostic includes credential/config digests, paths or native auth output.
func runtimeChangeEvidence(harness string, before, after sdkRuntimeIdentity, disposition string) {
	log.Printf("agent_runtime_change harness=%s reasons=%s disposition=%s", harness, before.changes(after), disposition)
}

func (h *sdkChatHost) runtimeChangeEvidence(harness string, before, after sdkRuntimeIdentity, disposition string) {
	h.mu.Lock()
	if h.runtimeObserved == nil {
		h.runtimeObserved = make(map[string]sdkRuntimeIdentity)
	}
	changed := h.runtimeObserved[harness] != after
	h.runtimeObserved[harness] = after
	h.mu.Unlock()
	if changed {
		runtimeChangeEvidence(harness, before, after, disposition)
	}
}
