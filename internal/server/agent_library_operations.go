package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/sessiond"
	"github.com/kenotron-ms/chiso/internal/transport"
)

type libraryOperation struct {
	UpdateTarget     string    `json:"updateTarget,omitempty"`
	ID               string    `json:"id"`
	Kind             string    `json:"kind"`
	State            string    `json:"state"`
	Workspace        string    `json:"workspace,omitempty"`
	Pane             int       `json:"pane,omitempty"`
	ExitCode         *int      `json:"exitCode,omitempty"`
	Error            string    `json:"error,omitempty"`
	StartedAt        time.Time `json:"startedAt"`
	AuthConfirmed    bool      `json:"authConfirmed,omitempty"`
	AuthBaseline     string    `json:"authBaseline,omitempty"`
	NextAuthCheck    time.Time `json:"nextAuthCheck,omitempty"`
	PTYKnown         bool      `json:"ptyKnown,omitempty"`
	PTYAlive         bool      `json:"ptyAlive,omitempty"`
	CommandRequested bool      `json:"commandRequested,omitempty"`
	Executable       string    `json:"executable,omitempty"`
	Fingerprint      string    `json:"fingerprint,omitempty"`
	DaemonRevision   string    `json:"daemonRevision,omitempty"`
	OutputAvailable  bool      `json:"outputAvailable,omitempty"`
	CanRestartAuth   bool      `json:"canRestartAuth,omitempty"`
	output           []byte
	outputPane       int
	recovering       bool
	recoveryWake     chan struct{}
	admitting        bool
}

func shellLibraryQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'" }
func libraryOperationCommand(id, kind, path string) (string, error) {
	if kind == "reinstall" {
		kind = "install"
	}
	if kind == "auth" {
		q := shellLibraryQuote(path)
		switch id {
		case "codex":
			return libraryAuthCommand(q), nil
		case "claude":
			return libraryAuthCommand(q), nil
		case "copilot":
			return libraryAuthCommand(q + " login"), nil
		case "opencode":
			return libraryAuthCommand(q + " auth login"), nil
		case "pi":
			return libraryAuthCommand(q), nil
		case "deepseek":
			return libraryAuthCommand(q), nil
		case "antigravity":
			if antigravityMode() == "api-key" {
				command, err := librarySetupAdapterCommand(id, "auth", path)
				if err != nil {
					return "", err
				}
				modePath, err := antigravityModePath()
				if err != nil {
					return "", err
				}
				// Read the instance secret inside the adapter, never in shell text.
				return "XDG_DATA_HOME=" + shellLibraryQuote(filepath.Dir(filepath.Dir(modePath))) + " " + command, nil
			}
			// Match the supported Google login route: API-key overrides must not
			// divert it, and a code/callback return must never echo into history.
			return libraryAuthCommand("unset GEMINI_API_KEY GOOGLE_API_KEY; stty -echo && " + q + ` --settings '{"modelProvider":""}' acp --login`), nil
		case "amplifier-unified":
			return librarySetupAdapterCommand(id, "enable", path)
		}
	}
	return librarySetupAdapterCommand(id, kind, path)
}
func libraryAuthCommand(command string) string {
	var prefix strings.Builder
	for _, entry := range sdkSidecarXDGEnv() {
		key, value, ok := strings.Cut(entry, "=")
		// Provider credentials match SDK use; Chiso daemon routing stays isolated.
		if ok && key != "XDG_RUNTIME_DIR" {
			fmt.Fprintf(&prefix, "export %s=%s; ", key, shellLibraryQuote(value))
		}
	}
	return prefix.String() + command
}
func librarySetupAdapterCommand(id, kind, path string) (string, error) {
	if _, ok := libraryDefinition(id); !ok {
		return "", fmt.Errorf("Unsupported agent setup")
	}
	binary, err := os.Executable()
	if err != nil {
		return "", err
	}
	return shellLibraryQuote(binary) + " agent-setup " + shellLibraryQuote(id) + " " + shellLibraryQuote(kind) + " " + shellLibraryQuote(path), nil
}

// A reconnect must never send credentials to a shell restored by a different
// daemon generation. Socket identity is stable across serve-only restarts.
func libraryDaemonRevision() string {
	path, err := sessiond.ClientSocketPath()
	if err != nil {
		return ""
	}
	info, err := os.Stat(path)
	if err != nil {
		return ""
	}
	value := fmt.Sprintf("%s:%d:%d", path, libraryFileID(info), info.ModTime().UnixNano())
	sum := sha256.Sum256([]byte(value))
	return fmt.Sprintf("%x", sum[:])
}
func libraryOperationPending(op *libraryOperation) bool {
	return op != nil && (op.State == "running" || op.State == "uncertain")
}

// A missing observer is not proof that a command stopped. Only offer a new
// sign-in once its owning daemon was replaced or its pane is known to be gone.
func libraryAuthInterrupted(id string, op *libraryOperation) bool {
	if id != "antigravity" || op == nil || op.Kind != "auth" || op.State != "uncertain" || op.admitting {
		return false
	}
	revision := libraryDaemonRevision()
	return revision != "" && op.DaemonRevision != "" && (revision != op.DaemonRevision || op.PTYKnown && !op.PTYAlive)
}
func libraryOperationPath(id string) string {
	return filepath.Join(sdkDataDir(), "agent-operations", id+".json")
}
func libraryOperationResult(id string) string {
	return filepath.Join(sdkDataDir(), "agent-operations", id+".exit")
}
func saveLibraryOperation(id string, op *libraryOperation) error {
	path := libraryOperationPath(id)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	data, err := json.Marshal(op)
	if err != nil {
		return err
	}
	return atomicfile.Write(path, data, 0600)
}
func libraryOperationArgs(id string, op *libraryOperation) ([]string, error) {
	command, err := libraryOperationCommand(id, op.Kind, op.Executable)
	if id == "codex" && op.Kind == "update" && op.UpdateTarget != "" {
		command += " " + shellLibraryQuote(op.UpdateTarget)
	}
	if err != nil {
		return nil, err
	}
	resultPath := libraryOperationResult(op.ID)
	receipt := "result=$?; umask 077; printf '%s\\n' \"$result\" > " + shellLibraryQuote(resultPath+".tmp") + "; mv " + shellLibraryQuote(resultPath+".tmp") + " " + shellLibraryQuote(resultPath)
	wrapper := "trap " + shellLibraryQuote(receipt) + " EXIT; trap 'exit 130' INT; trap 'exit 143' TERM; bash -c " + shellLibraryQuote("set -o pipefail; "+command)
	return []string{"bash", "-c", wrapper}, nil
}

func (s *Server) failLibraryOperation(id, opID, message string) {
	l := s.agentLibrary
	l.mu.Lock()
	defer l.mu.Unlock()
	a := l.records[id]
	if a.Operation == nil || a.Operation.ID != opID {
		return
	}
	if id == "codex" && a.Operation.Kind == "update" {
		invalidateAgentVersion(a.Operation.Executable)
		if s.agentVersions != nil {
			s.agentVersions.invalidate(id)
		}
		a.UpdateAvailable = false
		a.UpdateTarget = ""
		a.UpdateError = "The last Codex update did not finish. Review its setup output, then refresh Codex before trying again."
	}
	a.Operation.State = "failed"
	a.Operation.Error = message
	a.Error = message
	a.errorLayer = "operation"
	a.Revision++
	_ = saveLibraryOperation(id, a.Operation)
}
func (s *Server) startLibraryOperation(_ context.Context, id, kind string, selection ...string) {
	s.reconcileLibraryAgent(id, true)
	l := s.agentLibrary
	l.mu.Lock()
	a := l.records[id]
	if libraryOperationPending(a.Operation) {
		l.mu.Unlock()
		return
	}
	if a.Uncertainty != "" {
		l.mu.Unlock()
		return
	}
	if kind == "auth" && !a.Enabled {
		l.mu.Unlock()
		return
	}
	if kind == "install" && a.Installation != "absent" {
		l.mu.Unlock()
		return
	}
	if kind != "install" && a.Installation != "present" {
		l.mu.Unlock()
		return
	}
	if (kind == "update" || kind == "reinstall") && s.libraryHasActiveChats(id) {
		l.mu.Unlock()
		return
	}
	if id == "codex" && kind == "update" && (a.UpdateTarget == "" || a.UpdateError != "" || len(selection) == 0 || selection[0] != a.UpdateTarget) {
		l.mu.Unlock()
		return
	}
	op := &libraryOperation{UpdateTarget: a.UpdateTarget, ID: sdkID(), Kind: kind, State: "running", StartedAt: time.Now().UTC(), Executable: a.executable, Fingerprint: a.fingerprint, admitting: true}
	if d, ok := libraryDefinition(id); ok {
		op.AuthBaseline, _ = libraryConfigFacts(d)
	}
	a.Operation = op
	_, err := libraryOperationArgs(id, op)
	if err == nil {
		err = saveLibraryOperation(id, op)
	}
	if err != nil {
		op.State = "failed"
		op.Error = "Could not prepare the selected operation"
		a.Error = op.Error
		a.errorLayer = "operation"
		a.Revision++
		l.mu.Unlock()
		return
	}
	name := "Setup · " + a.Name + " · " + op.ID
	operationContext := l.ctx
	if operationContext == nil {
		operationContext = context.Background()
	}
	l.mu.Unlock()
	go func() {
		defer func() { l.mu.Lock(); op.admitting = false; l.mu.Unlock() }()
		ctx, cancel := context.WithTimeout(operationContext, 15*time.Second)
		defer cancel()
		daemon, err := s.hub.Dial(ctx, transport.HostRef{})
		if err != nil {
			s.failLibraryOperation(id, op.ID, "Could not connect to sessiond")
			return
		}
		defer daemon.Close()
		epoch := libraryDaemonRevision()
		if epoch == "" {
			s.failLibraryOperation(id, op.ID, "Could not identify setup daemon")
			return
		}
		l.mu.Lock()
		op.DaemonRevision = epoch
		err = saveLibraryOperation(id, op)
		l.mu.Unlock()
		if err != nil {
			s.uncertainLibraryOperation(id, op.ID, "Could not persist setup daemon identity")
			return
		}
		daemon.SetHandlers(s.libraryOperationHandlers(id, op.ID))
		go func() { _ = daemon.Run(); s.lostLibraryOperationPTY(id, op.ID) }()
		setupDir := filepath.Join(sdkDataDir(), "agent-setup", id)
		if err := os.MkdirAll(setupDir, 0700); err != nil {
			s.failLibraryOperation(id, op.ID, "Could not prepare setup directory")
			return
		}
		workspace, err := daemon.CreateWorkspace(name, setupDir)
		if err != nil { // Reconcile an uncertain acknowledgement before any mutation retry.
			if list, listErr := daemon.ListWorkspaces(); listErr == nil {
				for _, ws := range list {
					if ws.Name == name {
						workspace = ws.WorkspaceID
						err = nil
						break
					}
				}
			}
		}
		if err != nil {
			s.uncertainLibraryOperation(id, op.ID, "Could not confirm setup workspace creation; no command was replayed")
			return
		}
		l.mu.Lock()
		op.Workspace = workspace
		err = saveLibraryOperation(id, op)
		l.mu.Unlock()
		if err != nil {
			s.uncertainLibraryOperation(id, op.ID, "Could not persist setup workspace handle")
			return
		}
		if _, err = daemon.Attach(workspace, "desktop", "cli"); err != nil {
			s.uncertainLibraryOperation(id, op.ID, "Could not attach the retained setup workspace")
			return
		}
		args, err := libraryOperationArgs(id, op)
		if err != nil {
			s.failLibraryOperation(id, op.ID, "Could not prepare official command")
			return
		}
		l.mu.Lock()
		op.CommandRequested = true
		err = saveLibraryOperation(id, op)
		l.mu.Unlock()
		if err != nil {
			s.uncertainLibraryOperation(id, op.ID, "Could not persist command intent; no command was replayed")
			return
		}
		pane, err := daemon.CreatePane(args, "", 0, op.ID)
		if err != nil {
			if comp, attachErr := daemon.Attach(workspace, "desktop", "cli"); attachErr == nil {
				for _, p := range comp.Panes {
					if p.ClientRef == op.ID {
						pane = p.PaneID
						err = nil
						break
					}
				}
			}
		}
		if err != nil {
			s.uncertainLibraryOperation(id, op.ID, "Could not confirm PTY creation; inspect retained setup workspace before another action")
			return
		}
		l.mu.Lock()
		op.Pane = pane
		if !op.PTYKnown {
			op.PTYKnown = true
			op.PTYAlive = true
		}
		err = saveLibraryOperation(id, op)
		l.mu.Unlock()
		if err != nil {
			s.uncertainLibraryOperation(id, op.ID, "Could not persist setup PTY handle; command was not replayed")
		}
		s.observeLibraryOperation(operationContext, id, op.ID)
	}()
}
func (s *Server) uncertainLibraryOperation(id, opID, message string) {
	l := s.agentLibrary
	l.mu.Lock()
	defer l.mu.Unlock()
	a := l.records[id]
	if a.Operation == nil || a.Operation.ID != opID {
		return
	}
	a.Operation.State = "uncertain"
	a.Operation.Error = message
	a.Uncertainty = message
	_ = saveLibraryOperation(id, a.Operation)
}
func (s *Server) observeLibraryOperation(ctx context.Context, id, opID string) {
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		l := s.agentLibrary
		l.mu.Lock()
		a := l.records[id]
		op := a.Operation
		pending := op != nil && op.ID == opID && libraryOperationPending(op)
		l.mu.Unlock()
		if !pending {
			return
		}
		data, receiptErr := os.ReadFile(libraryOperationResult(opID))
		l.mu.Lock()
		if a.Operation != op || !libraryOperationPending(op) {
			l.mu.Unlock()
			return
		}
		observedExit := op.ExitCode
		l.mu.Unlock()
		if receiptErr == nil || observedExit != nil {
			code, err := 0, error(nil)
			if receiptErr == nil {
				code, err = strconv.Atoi(strings.TrimSpace(string(data)))
			} else {
				code = *observedExit
			}
			if err != nil || code < 0 || code > 255 {
				s.uncertainLibraryOperation(id, opID, "Invalid setup outcome receipt")
				return
			}
			s.reconcileLibraryAgent(id, true)
			l.mu.Lock()
			if a.Operation != op || !libraryOperationPending(op) {
				l.mu.Unlock()
				return
			}
			op.ExitCode = &code
			op.PTYKnown = true
			op.PTYAlive = false
			present := a.Installation == "present"
			kind := op.Kind
			l.mu.Unlock()
			// Leaving a native TUI after confirmed sign-in is an ordinary
			// runtime stop; authentication and enabled intent remain known.
			cancelledAfterAuth := kind == "auth" && op.AuthConfirmed && (code == 130 || code == 143)
			if code != 0 && !cancelledAfterAuth {
				s.failLibraryOperation(id, opID, fmt.Sprintf("Official command exited with status %d", code))
				return
			}
			if !present {
				s.failLibraryOperation(id, opID, "Command completed but an executable was not confirmed")
				return
			}
			l.mu.Lock()
			if a.Operation != op || !libraryOperationPending(op) {
				l.mu.Unlock()
				return
			}
			if kind == "install" {
				if _, known := l.intents[id]; !known {
					l.intents[id] = false
					a.Enabled = false
					err = l.saveIntentsLocked()
				}
			}
			if err == nil {
				if id == "codex" && kind == "update" {
					invalidateAgentVersion(op.Executable)
					if s.agentVersions != nil {
						s.agentVersions.invalidate(id)
					}
					a.UpdateAvailable = false
					a.UpdateTarget = ""
					a.UpdateError = ""
					// A successful current adapter has freshly confirmed this receipt.
					if selected, decodeErr := decodeCodexTarget(op.UpdateTarget); decodeErr == nil {
						a.Version = codexReleaseVersion(selected.Version)
					}
				}
				op.State = "complete"
				op.Error = ""
				if a.errorLayer != "runtime" {
					a.Error = ""
					a.errorLayer = ""
				}
				a.Uncertainty = ""
				a.Revision++
				err = saveLibraryOperation(id, op)
			}
			l.mu.Unlock()
			if err != nil {
				s.uncertainLibraryOperation(id, opID, "Command completed; state could not be saved")
				return
			}
			if kind == "auth" {
				s.checkLibraryAgent(ctx, id, true)
			}
			s.refreshLibraryVersion(ctx, id)
			return
		}
		s.confirmLibraryNativeAuth(ctx, id, opID)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (s *Server) recoverLibraryOperations(ctx context.Context) {
	for _, d := range libraryAgents {
		data, err := os.ReadFile(libraryOperationPath(d.ID))
		if err != nil {
			continue
		}
		var op libraryOperation
		if json.Unmarshal(data, &op) != nil || op.ID == "" {
			continue
		}
		// sdkID is a filename-safe opaque identifier, never accept a path from disk.
		if filepath.Base(op.ID) != op.ID {
			continue
		}
		op.PTYKnown = false
		op.PTYAlive = false
		s.agentLibrary.mu.Lock()
		s.agentLibrary.records[d.ID].Operation = &op
		if op.State == "failed" {
			s.agentLibrary.records[d.ID].Error = op.Error
			s.agentLibrary.records[d.ID].errorLayer = "operation"
		}
		s.agentLibrary.mu.Unlock()
		if libraryOperationPending(&op) {
			go s.observeLibraryOperation(ctx, d.ID, op.ID)
			go s.recoverLibraryOperationPTY(ctx, d.ID, op.ID)
		}
	}
}

func (s *Server) handleAgentLibraryTerminal(w http.ResponseWriter, r *http.Request) {
	readOnly := r.URL.Query().Get("readonly") == "true"
	id := r.PathValue("harness")
	l := s.agentLibrary
	l.mu.Lock()
	a := l.records[id]
	if a == nil || a.Operation == nil || a.Operation.Workspace == "" {
		l.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	op := *a.Operation
	l.mu.Unlock()
	if r.URL.Query().Get("operation") != op.ID {
		http.Error(w, "Setup operation changed; reopen the selected agent", http.StatusConflict)
		return
	}
	// sessiond removes exited panes. Keep a bounded private in-memory view of
	// their final output; never write auth/installer output to another log or
	// expose it through the metadata API. Read-only sockets ignore all input.
	if readOnly && len(op.output) > 0 && op.outputPane == op.Pane {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		conn.SetReadLimit(64 << 10)
		if err := conn.Write(r.Context(), websocket.MessageBinary, op.output); err != nil {
			return
		}
		for {
			if _, _, err := conn.Read(r.Context()); err != nil {
				return
			}
		}
	}
	// Workspace creation is acknowledged before CreatePane. Never bind a
	// socket to its temporary zero pane: it would silently discard all output
	// from the eventual setup pane. The terminal reconnects with the same
	// operation handle once sessiond has acknowledged the actual PTY.
	if !op.PTYKnown || op.Pane <= 0 {
		http.Error(w, "Setup PTY is still being prepared", http.StatusConflict)
		return
	}
	if op.DaemonRevision == "" || op.DaemonRevision != libraryDaemonRevision() {
		http.Error(w, "Setup daemon changed; the retained command outcome is unconfirmed", http.StatusConflict)
		return
	}
	if r.URL.Query().Get("operation") != op.ID {
		http.Error(w, "Setup operation changed; reopen the selected agent", http.StatusConflict)
		return
	}
	// Default WebSocket origin checks require same-origin; all routes use app auth.
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(64 << 10)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	daemon, err := s.hub.Dial(ctx, transport.HostRef{})
	if err != nil {
		return
	}
	defer daemon.Close()
	var mu sync.Mutex
	daemon.SetHandlers(sessiond.Handlers{OnPaneOutput: func(pane uint32, data []byte) {
		if int(pane) != op.Pane {
			return
		}
		mu.Lock()
		defer mu.Unlock()
		if conn.Write(ctx, websocket.MessageBinary, data) != nil {
			cancel()
		}
	}, OnPaneClosed: func(_ int, _ *int, _ int64) {
		if !readOnly {
			cancel()
		}
	}})
	go func() { _ = daemon.Run(); cancel() }()
	if _, err = daemon.Attach(op.Workspace, "desktop", "interactive"); err != nil {
		return
	}
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var input struct {
			Input string `json:"input"`
			Cols  int    `json:"cols"`
			Rows  int    `json:"rows"`
		}
		if json.Unmarshal(data, &input) != nil {
			return
		}
		if !readOnly && input.Cols > 0 && input.Cols <= 1000 && input.Rows > 0 && input.Rows <= 500 {
			_ = daemon.PaneFocus(uint32(op.Pane), input.Cols, input.Rows)
		}
		if input.Input != "" {
			l.mu.Lock()
			current := l.records[id].Operation
			writable := !readOnly && current != nil && current.ID == op.ID && libraryOperationPending(current) && current.PTYAlive && current.ExitCode == nil
			l.mu.Unlock()
			if writable {
				_ = daemon.Input(uint32(op.Pane), []byte(input.Input))
			}
		}
	}
}

func (s *Server) libraryHasActiveChats(id string) bool {
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, chat := range h.chats {
		if chat.Harness == id && (chat.State == "starting" || chat.State == "working") {
			return true
		}
	}
	return false
}

// Existing authenticated native sessions remain owned by sessiond and block
// updates while alive. Disabling intent does not terminate them.
func (s *Server) libraryHasProtectedSetup(id string) bool {
	l := s.agentLibrary
	l.mu.Lock()
	defer l.mu.Unlock()
	a := l.records[id]
	return a != nil && libraryOperationPending(a.Operation) && a.Operation.AuthConfirmed
}
func (s *Server) confirmLibraryNativeAuth(ctx context.Context, id, opID string) {
	if id != "codex" && id != "claude" {
		return
	}
	l := s.agentLibrary
	l.mu.Lock()
	a := l.records[id]
	op := a.Operation
	inspect := op != nil && op.ID == opID && op.Kind == "auth" && !op.AuthConfirmed && op.PTYKnown && op.PTYAlive && a.Enabled && !time.Now().Before(op.NextAuthCheck)
	baseline := ""
	if op != nil {
		baseline = op.AuthBaseline
	}
	l.mu.Unlock()
	if !inspect {
		return
	}
	d, _ := libraryDefinition(id)
	fingerprint, uncertainty := libraryConfigFacts(d)
	if uncertainty != "" || fingerprint == baseline {
		return
	}
	l.mu.Lock()
	if a.Operation != op {
		l.mu.Unlock()
		return
	}
	op.AuthBaseline = fingerprint
	_ = saveLibraryOperation(id, op)
	l.mu.Unlock()
	if !s.checkLibraryAgent(ctx, id, true) {
		l.mu.Lock()
		if a.Operation == op && a.CheckedAt.IsZero() {
			op.AuthBaseline = baseline
			op.NextAuthCheck = time.Now().Add(5 * time.Second)
			_ = saveLibraryOperation(id, op)
		}
		l.mu.Unlock()
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if a.Operation == op && op.PTYAlive && a.Auth == "verified" {
		op.AuthConfirmed = true
		op.Error = ""
		_ = saveLibraryOperation(id, op)
	}
}
func (s *Server) libraryOperationHandlers(id, opID string) sessiond.Handlers {
	return sessiond.Handlers{OnPaneOutput: func(pane uint32, data []byte) {
		l := s.agentLibrary
		l.mu.Lock()
		defer l.mu.Unlock()
		op := l.records[id].Operation
		if op == nil || op.ID != opID || op.Pane != 0 && op.Pane != int(pane) {
			return
		}
		if op.outputPane != int(pane) {
			op.output = nil
			op.outputPane = int(pane)
		}
		op.output = append(op.output, data...)
		if len(op.output) > 64<<10 {
			op.output = append([]byte(nil), op.output[len(op.output)-(64<<10):]...)
		}
	}, OnPaneClosed: func(pane int, code *int, _ int64) {
		go func() {
			l := s.agentLibrary
			l.mu.Lock()
			defer l.mu.Unlock()
			op := l.records[id].Operation
			if op == nil || op.ID != opID || (op.Pane == 0 || op.Pane != pane) {
				return
			}
			op.PTYKnown = true
			op.PTYAlive = false
			if code != nil {
				value := *code
				op.ExitCode = &value
			} else {
				op.State = "uncertain"
				op.Error = "Setup terminal closed without a confirmed command outcome"
			}
			_ = saveLibraryOperation(id, op)
		}()
	}}
}
func (s *Server) lostLibraryOperationPTY(id, opID string) {
	l := s.agentLibrary
	l.mu.Lock()
	op := l.records[id].Operation
	if op == nil || op.ID != opID || !libraryOperationPending(op) || op.ExitCode != nil {
		l.mu.Unlock()
		return
	}
	op.PTYKnown = false
	op.PTYAlive = false
	op.State = "uncertain"
	op.Error = "Setup observation was lost; retaining the operation handle"
	_ = saveLibraryOperation(id, op)
	ctx := l.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	l.mu.Unlock()
	go s.recoverLibraryOperationPTY(ctx, id, opID)
}
func (s *Server) recoverLibraryOperationPTY(ctx context.Context, id, opID string) {
	l := s.agentLibrary
	l.mu.Lock()
	op := l.records[id].Operation
	if op == nil || op.ID != opID || op.recovering {
		l.mu.Unlock()
		return
	}
	op.recovering = true
	if op.recoveryWake == nil {
		op.recoveryWake = make(chan struct{}, 1)
	}
	wake := op.recoveryWake
	l.mu.Unlock()
	defer func() { l.mu.Lock(); op.recovering = false; l.mu.Unlock() }()
	delay := time.Second
	for {
		l := s.agentLibrary
		l.mu.Lock()
		op := l.records[id].Operation
		if op == nil || op.ID != opID || !libraryOperationPending(op) || op.ExitCode != nil {
			l.mu.Unlock()
			return
		}
		workspace, pane := op.Workspace, op.Pane
		name := "Setup · " + l.records[id].Name + " · " + opID
		admitting := op.admitting && !op.CommandRequested
		l.mu.Unlock()
		if admitting {
			select {
			case <-ctx.Done():
				return
			case <-time.After(250 * time.Millisecond):
			}
			continue
		}
		{
			dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			daemon, err := s.hub.Dial(dialCtx, transport.HostRef{})
			cancel()
			if err == nil {
				if op.DaemonRevision == "" || op.DaemonRevision != libraryDaemonRevision() {
					l.mu.Lock()
					if l.records[id].Operation == op && libraryOperationPending(op) {
						op.PTYKnown = false
						op.PTYAlive = false
						op.State = "uncertain"
						op.Error = "Setup daemon changed; the retained command outcome is unconfirmed"
						_ = saveLibraryOperation(id, op)
					}
					l.mu.Unlock()
					_ = daemon.Close()
					return
				}
				daemon.SetHandlers(s.libraryOperationHandlers(id, opID))
				done := make(chan struct{})
				go func() { _ = daemon.Run(); close(done) }()
				if workspace == "" {
					if list, listErr := daemon.ListWorkspaces(); listErr == nil {
						for _, ws := range list {
							if ws.Name == name {
								workspace = ws.WorkspaceID
								break
							}
						}
					}
				}
				if workspace == "" {
					_ = daemon.Close()
					select {
					case <-ctx.Done():
						return
					case <-time.After(delay):
					case <-wake:
					}
					delay = min(delay*2, time.Minute)
					continue
				}
				l.mu.Lock()
				if l.records[id].Operation == op {
					op.Workspace = workspace
					_ = saveLibraryOperation(id, op)
				}
				l.mu.Unlock()
				comp, err := daemon.Attach(workspace, "desktop", "cli")
				if err == nil {
					found := false
					for _, p := range comp.Panes {
						if p.PaneID == pane || p.ClientRef == opID {
							pane = p.PaneID
							found = true
							break
						}
					}
					if !found {
						s.reconcileLibraryAgent(id, true)
						l.mu.Lock()
						a := l.records[id]
						mayAdmit := a.Operation == op && libraryOperationPending(op) && op.ExitCode == nil && !op.CommandRequested
						if mayAdmit && op.Kind == "install" && a.Installation == "present" {
							op.State = "complete"
							op.Error = ""
							_ = saveLibraryOperation(id, op)
							mayAdmit = false
						}
						if mayAdmit && op.Fingerprint != a.fingerprint {
							op.State = "failed"
							op.Error = "Agent configuration changed before setup admission"
							a.Error = op.Error
							a.errorLayer = "operation"
							a.Revision++
							_ = saveLibraryOperation(id, op)
							mayAdmit = false
						}
						if mayAdmit && op.Kind == "auth" && !a.Enabled {
							op.State = "cancelled"
							_ = saveLibraryOperation(id, op)
							mayAdmit = false
						}
						var args []string
						if mayAdmit {
							args, err = libraryOperationArgs(id, op)
							if err == nil {
								op.CommandRequested = true
								err = saveLibraryOperation(id, op)
							}
							mayAdmit = err == nil
						}
						l.mu.Unlock()
						if mayAdmit {
							pane, err = daemon.CreatePane(args, "", 0, op.ID)
							if err == nil {
								found = true
							} else {
								if check, checkErr := daemon.Attach(workspace, "desktop", "cli"); checkErr == nil {
									for _, p := range check.Panes {
										if p.ClientRef == opID {
											pane = p.PaneID
											found = true
											break
										}
									}
								}
							}
						}
					}
					if found {
						l.mu.Lock()
						current := l.records[id].Operation == op && libraryOperationPending(op) && op.ExitCode == nil
						if current {
							op.Pane = pane
							op.PTYKnown = true
							op.PTYAlive = true
							op.State = "running"
							op.Error = ""
							_ = saveLibraryOperation(id, op)
						}
						l.mu.Unlock()
						if !current {
							_ = daemon.Close()
							return
						}
						select {
						case <-ctx.Done():
							_ = daemon.Close()
							return
						case <-done:
						}
						l.mu.Lock()
						if l.records[id].Operation == op && libraryOperationPending(op) && op.ExitCode == nil {
							op.PTYKnown = false
							op.PTYAlive = false
							op.State = "uncertain"
							op.Error = "Retaining setup handle while reconnecting to sessiond"
							_ = saveLibraryOperation(id, op)
						}
						l.mu.Unlock()
					} else {
						l.mu.Lock()
						if l.records[id].Operation == op && libraryOperationPending(op) && op.ExitCode == nil {
							op.PTYKnown = true
							op.PTYAlive = false
							op.State = "uncertain"
							op.Error = "Retained setup pane is no longer present; command outcome is unconfirmed"
							_ = saveLibraryOperation(id, op)
						}
						l.mu.Unlock()
						_ = daemon.Close()
						return
					}
				}
				_ = daemon.Close()
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		case <-wake:
		}
		delay = min(delay*2, time.Minute)
	}
}

func (s *Server) wakeLibraryOperationRecovery(id string) {
	l := s.agentLibrary
	l.mu.Lock()
	op := l.records[id].Operation
	if op == nil || !libraryOperationPending(op) {
		l.mu.Unlock()
		return
	}
	if op.recoveryWake == nil {
		op.recoveryWake = make(chan struct{}, 1)
	}
	select {
	case op.recoveryWake <- struct{}{}:
	default:
	}
	ctx := l.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	opID := op.ID
	l.mu.Unlock()
	go s.recoverLibraryOperationPTY(ctx, id, opID)
}
