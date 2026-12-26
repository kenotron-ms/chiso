package server

// The library owns cheap local facts. Rendering it never executes a harness or
// contacts a provider/registry. Selected checks are coordinated here, including
// callers outside Settings, so windows cannot race an older result into view.
import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/identity"
)

type libraryAgentDefinition struct {
	ID, Name, Command string
	Config            []string
}

var libraryAgents = []libraryAgentDefinition{
	{"crush", "Crush", "", []string{".config/crush/crush.json", ".config/crush/crushrc"}},
	{"codex", "Codex", "codex", []string{".codex/auth.json", ".codex/config.toml"}},
	{"claude", "Claude Code", "claude", []string{".claude/.credentials.json", ".claude/settings.json"}},
	{"antigravity", "Antigravity", "agy", []string{".config/antigravity", ".gemini"}},
	{"copilot", "GitHub Copilot", "copilot", []string{".copilot/config.json"}},
	{"opencode", "OpenCode", "opencode", []string{".config/opencode/opencode.json", ".local/share/opencode/auth.json"}},
	{"pi", "Pi", "pi", []string{".pi/agent/auth.json", ".pi/agent/settings.json"}},
	{"deepseek", "DeepSeek Harness", "dsh", []string{".config/dsh"}},
	{"amplifier-unified", "Amplifier", "amplifier-unified", nil},
}

type libraryAgent struct {
	ID                 string            `json:"id"`
	Name               string            `json:"name"`
	Installation       string            `json:"installation"`
	Enabled            bool              `json:"enabled"`
	Ready              bool              `json:"ready"`
	Auth               string            `json:"auth"`
	RuntimeRevision    uint64            `json:"runtimeRevision"`
	Runtime            string            `json:"runtime"`
	Revision           uint64            `json:"revision"`
	Version            string            `json:"version,omitempty"`
	LatestVersion      string            `json:"latestVersion,omitempty"`
	UpdateError        string            `json:"updateError,omitempty"`
	UpdateTarget       string            `json:"updateTarget,omitempty"`
	UpdateAvailable    bool              `json:"updateAvailable"`
	Error              string            `json:"error,omitempty"`
	Uncertainty        string            `json:"uncertainty,omitempty"`
	CheckedAt          time.Time         `json:"checkedAt,omitempty"`
	Operation          *libraryOperation `json:"operation,omitempty"`
	Checking           bool              `json:"checking"`
	Recovery           *libraryRecovery  `json:"recovery,omitempty"`
	fingerprint        string
	authFingerprint    string
	discoveryError     error
	localBackoff       time.Duration
	nextLocalAttempt   time.Time
	executable         string
	check              *libraryCheck
	refresh            *libraryCheck
	errorLayer         string
	localFactsRevision uint64
	checkedIdentity    sdkRuntimeIdentity
	checkedDefaults    string
	checkedAuthority   uint64
}
type libraryCheck struct {
	key             uint64
	runtimeRevision uint64
	done            chan struct{}
	ready           bool
	identity        sdkRuntimeIdentity
	defaults        string
	authority       uint64
}
type agentLibrary struct {
	mu         sync.Mutex
	records    map[string]*libraryAgent
	intents    map[string]bool
	path       string
	slots      chan struct{}
	wake       chan string
	runtime    map[string]libraryRuntimeObservation
	ctx        context.Context
	epoch      string
	sequence   uint64
	favoriteMu sync.Mutex
	favorite   *libraryFavorite
}

func newAgentLibrary() *agentLibrary {
	l := &agentLibrary{records: map[string]*libraryAgent{}, intents: map[string]bool{}, path: filepath.Join(sdkDataDir(), "agent-library.json"), slots: make(chan struct{}, 2), wake: make(chan string, 32), epoch: sdkID()}
	if data, err := os.ReadFile(l.path); err == nil {
		_ = json.Unmarshal(data, &l.intents)
	}
	for _, d := range libraryAgents {
		l.records[d.ID] = &libraryAgent{ID: d.ID, Name: d.Name, Installation: "unknown", Auth: "unknown", Runtime: "unknown", Revision: 1}
	}
	return l
}
func libraryDefinition(id string) (libraryAgentDefinition, bool) {
	for _, d := range libraryAgents {
		if d.ID == id {
			return d, true
		}
	}
	return libraryAgentDefinition{}, false
}
func (l *agentLibrary) saveIntentsLocked() error {
	data, err := json.Marshal(l.intents)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(l.path), 0700); err != nil {
		return err
	}
	return atomicfile.Write(l.path, data, 0600)
}

func libraryCommand(d libraryAgentDefinition) string {
	if d.ID == "amplifier-unified" {
		if path, err := unifiedExecutable(); err == nil {
			return path
		}
	}
	key := map[string]string{"codex": "MUXTERM_CODEX_COMMAND", "claude": "MUXTERM_CLAUDE_COMMAND", "opencode": "MUXTERM_ACP_OPENCODE_COMMAND", "antigravity": "MUXTERM_ACP_ANTIGRAVITY_COMMAND"}[d.ID]
	if key != "" {
		if command := identity.Getenv(key); command != "" {
			return command
		}
	}
	return d.Command
}

// Discovery retains access errors instead of conflating them with absence.
// Only declared PATH entries and known user installation directories are read.
func libraryLocalFacts(d libraryAgentDefinition) (path, installation, fingerprint, uncertainty string) {
	if d.ID == "crush" {
		binary, err := os.Executable()
		if err != nil {
			return "", "unknown", "", "Embedded runtime unavailable"
		}
		return binary, "present", "embedded-crush-04b3db339972", ""
	}
	command := libraryCommand(d)
	home, _ := os.UserHomeDir()
	candidates := []string{command}
	if !filepath.IsAbs(command) && !strings.ContainsAny(command, "/\\") {
		candidates = nil
		for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
			if dir != "" {
				candidates = append(candidates, filepath.Join(dir, command))
			}
		}
		for _, dir := range []string{".local/bin", ".npm-global/bin", ".opencode/bin"} {
			candidates = append(candidates, filepath.Join(home, dir, command))
		}
		for _, dir := range []string{"/usr/local/bin", "/opt/homebrew/bin", "/opt/local/bin"} {
			candidates = append(candidates, filepath.Join(dir, command))
		}
		if d.ID == "antigravity" {
			if dir, err := antigravityCLILegacyManagedDir(); err == nil {
				candidates = append(candidates, filepath.Join(dir, "agy"))
			}
		}
	}
	installation = "absent"
	h := sha256.New()
	for _, candidate := range candidates {
		info, err := os.Stat(candidate)
		if err != nil {
			if !errors.Is(err, os.ErrNotExist) {
				uncertainty = "Installation paths could not be inspected"
			}
			fmt.Fprintf(h, "%s:%v;", candidate, err)
			continue
		}
		target, err := filepath.EvalSymlinks(candidate)
		if err != nil {
			uncertainty = "Executable symlink could not be resolved"
			continue
		}
		fmt.Fprintf(h, "%s:%s:%v:%d:%d:%d;", candidate, target, info.Mode(), info.Size(), info.ModTime().UnixNano(), libraryFileID(info))
		if info.Mode().IsRegular() && info.Mode()&0111 != 0 && path == "" {
			// Wrappers may dispatch by argv[0] (for example dsh/pi aliases).
			// Fingerprint the target, but launch the selected alias itself.
			path, _ = filepath.Abs(candidate)
			installation = "present"
			uncertainty = ""
		} else if path == "" {
			uncertainty = "An installation path is not executable"
		}
	}
	if path != "" {
		uncertainty = ""
	}
	// A retained remote Unified connection is an installed bridge component,
	// independent of whether this computer owns the host's CLI. Only its safe
	// settings and token-file metadata are read; readiness stays selected-only.
	if d.ID == "amplifier-unified" {
		settings, err := readUnifiedSettings()
		if err != nil {
			uncertainty = "Amplifier connection metadata could not be inspected"
		} else if settings.Mode == "existing" {
			installation = "present"
			uncertainty = ""
		}
	}
	fingerprint = hex.EncodeToString(h.Sum(nil))
	return
}
func libraryConfigPaths(d libraryAgentDefinition) []string {
	paths := append([]string{}, d.Config...)
	if d.ID == "crush" {
		if root := os.Getenv("CRUSH_GLOBAL_CONFIG"); root != "" {
			paths = []string{filepath.Join(root, "crush.json"), filepath.Join(root, "crushrc")}
		}
	}
	if d.ID == "crush" {
		if root := os.Getenv("CRUSH_GLOBAL_DATA"); root != "" {
			paths = append(paths, filepath.Join(root, "crush.json"))
		}
	}
	if d.ID == "codex" {
		if root := os.Getenv("CODEX_HOME"); root != "" {
			paths = []string{filepath.Join(root, "auth.json"), filepath.Join(root, "config.toml")}
		}
	}
	if d.ID == "claude" {
		if root := os.Getenv("CLAUDE_CONFIG_DIR"); root != "" {
			paths = []string{filepath.Join(root, ".credentials.json"), filepath.Join(root, "settings.json")}
		}
	}
	if runtime.GOOS == "darwin" && (d.ID == "codex" || d.ID == "claude") {
		paths = append(paths, "Library/Keychains/login.keychain-db")
	}
	if d.ID == "amplifier-unified" {
		paths = append(paths, unifiedSettingsFile(), unifiedTokenFile())
	}
	return paths
}
func libraryConfigFacts(d libraryAgentDefinition) (fingerprint, uncertainty string) {
	home, _ := os.UserHomeDir()
	h := sha256.New()
	configPaths := libraryConfigPaths(d)
	if d.ID == "antigravity" {
		if path, err := antigravityModePath(); err == nil {
			configPaths = append(configPaths, path, filepath.Join(filepath.Dir(path), "secrets", "antigravity-api-key"))
		}
	}
	for _, relative := range configPaths {
		p := relative
		if !filepath.IsAbs(p) {
			p = filepath.Join(home, p)
		}
		info, err := os.Stat(p)
		if err == nil {
			fmt.Fprintf(h, "%s:%v:%d:%d:%d;", p, info.Mode(), info.Size(), info.ModTime().UnixNano(), libraryFileID(info))
		} else {
			fmt.Fprintf(h, "%s:%v;", p, err)
			// Codex's shared keychain file is only a discovery hint. Native
			// credential authority may remain readable through its OS API.
			if !errors.Is(err, os.ErrNotExist) && !(d.ID == "codex" && relative == "Library/Keychains/login.keychain-db") {
				uncertainty = "Configuration metadata could not be inspected"
			}
		}
	}
	return hex.EncodeToString(h.Sum(nil)), uncertainty
}

func (s *Server) reconcileLibraryAgent(id string, force ...bool) {
	l := s.agentLibrary
	l.mu.Lock()
	a := l.records[id]
	skip := a != nil && time.Now().Before(a.nextLocalAttempt) && (len(force) == 0 || !force[0])
	l.mu.Unlock()
	if skip {
		return
	}
	d, ok := libraryDefinition(id)
	if !ok {
		return
	}
	path, installation, fingerprint, installationUncertainty := libraryLocalFacts(d)
	authFingerprint, uncertainty := libraryConfigFacts(d)
	if installationUncertainty != "" {
		uncertainty = installationUncertainty
	}
	authFingerprint += sharedProviderStamp()
	fingerprint += authFingerprint
	defaults, _ := json.Marshal(s.aiHarnessDefault(id))
	sum := sha256.Sum256(defaults)
	fingerprint += hex.EncodeToString(sum[:])
	l.mu.Lock()
	defer l.mu.Unlock()
	a = l.records[id]
	if runtime.GOOS == "android" && id == "crush" {
		a.Enabled = true
	}
	if uncertainty != "" {
		if a.localBackoff == 0 {
			a.localBackoff = time.Minute
		} else {
			a.localBackoff = min(a.localBackoff*2, 15*time.Minute)
		}
		a.nextLocalAttempt = time.Now().Add(a.localBackoff)
	} else {
		a.localBackoff = 0
		a.nextLocalAttempt = time.Time{}
	}
	if fingerprint != a.fingerprint {
		a.Revision++
		a.localFactsRevision++
		a.fingerprint = fingerprint
		a.executable = path
		if a.authFingerprint != authFingerprint {
			a.Auth = "unknown"
			a.authFingerprint = authFingerprint
		}
		a.CheckedAt = time.Time{}
		a.Ready = false
		a.discoveryError = nil
		if installationUncertainty == "" {
			a.Installation = installation
		} // Keep last known presence on denied access.
		a.Uncertainty = uncertainty
		if value, exists := l.intents[id]; exists {
			a.Enabled = value
		} else {
			// Only the initial migration adopts existing installations. Later
			// external or app-owned installation never silently enables use.
			a.Enabled = installation == "present" && a.Revision == 2
			l.intents[id] = a.Enabled
			if err := l.saveIntentsLocked(); err != nil {
				a.Uncertainty = "Enabled intent could not be persisted"
			}
		}
	}
	runtime := s.sdkChats.runtimeStatus(id)
	// A shared host being alive is not proof this particular harness is running.
	a.Runtime = "stopped"
	if runtime.State == "running" {
		a.Runtime = "unknown"
	}
	if observation, ok := l.runtime[id]; ok && time.Since(observation.at) < 5*time.Second {
		a.Runtime = observation.state
	}
	s.sdkChats.mu.Lock()
	for _, chat := range s.sdkChats.chats {
		if chat.Harness == id && (chat.State == "working" || chat.State == "starting") {
			a.Runtime = map[string]string{"working": "running", "starting": "starting"}[chat.State]
			break
		}
	}
	s.sdkChats.mu.Unlock()

}
func (s *Server) runAgentLibrary(ctx context.Context) {
	s.agentLibrary.mu.Lock()
	s.agentLibrary.ctx = ctx
	s.agentLibrary.mu.Unlock()
	s.recoverLibraryOperations(ctx)
	watcher, _ := fsnotify.NewWatcher()
	if watcher != nil {
		defer watcher.Close()
	}
	watched := map[string]bool{}
	reconcile := func(id string, force ...bool) {
		s.reconcileLibraryAgent(id, force...)
		if watcher == nil {
			return
		}
		d, _ := libraryDefinition(id)
		home, _ := os.UserHomeDir()
		paths := append([]string{}, filepath.SplitList(os.Getenv("PATH"))...)
		for _, dir := range []string{".local/bin", ".npm-global/bin", ".opencode/bin"} {
			paths = append(paths, filepath.Join(home, dir))
		}
		for _, p := range libraryConfigPaths(d) {
			if !filepath.IsAbs(p) {
				p = filepath.Join(home, p)
			}
			paths = append(paths, filepath.Dir(p))
		}
		l := s.agentLibrary
		l.mu.Lock()
		executable := l.records[id].executable
		l.mu.Unlock()
		if executable != "" {
			paths = append(paths, filepath.Dir(executable))
		}
		paths = append(paths, "/usr/local/bin", "/opt/homebrew/bin", "/opt/local/bin")
		paths = append(paths, filepath.Dir(s.agentLibrary.path), filepath.Dir(unifiedSettingsFile()))
		for _, p := range paths {
			// Watch the nearest declared parent when an install/config directory
			// does not exist yet. This is nonrecursive and events stay scoped.
			for p != "" {
				if !watched[p] && watcher.Add(p) == nil {
					watched[p] = true
					break
				}
				if watched[p] {
					break
				}
				parent := filepath.Dir(p)
				if parent == p {
					break
				}
				p = parent
			}
		}
	}
	for _, d := range libraryAgents {
		reconcile(d.ID)
	}
	s.recoverLibraryFavorite(ctx)
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	var events <-chan fsnotify.Event
	var watchErrors <-chan error
	if watcher != nil {
		events = watcher.Events
		watchErrors = watcher.Errors
	}
	dirty := map[string]bool{}
	debounce := time.NewTimer(time.Hour)
	defer debounce.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case id := <-s.agentLibrary.wake:
			if id == "*" {
				for _, d := range libraryAgents {
					dirty[d.ID] = true
				}
			} else {
				dirty[id] = true
			}
			debounce.Reset(150 * time.Millisecond)
		case event := <-events:
			if event.Name == s.agentLibrary.path {
				s.reloadLibraryIntents()
			}
			home, _ := os.UserHomeDir()
			for _, d := range libraryAgents {
				l := s.agentLibrary
				l.mu.Lock()
				executable := l.records[d.ID].executable
				l.mu.Unlock()
				match := filepath.Base(event.Name) == filepath.Base(libraryCommand(d)) || event.Name == executable
				if executable != "" && event.Name == filepath.Dir(executable) {
					match = true
				}
				for _, relative := range libraryConfigPaths(d) {
					p := relative
					if !filepath.IsAbs(p) {
						p = filepath.Join(home, p)
					}
					if event.Name == p || filepath.Dir(event.Name) == p || event.Name == filepath.Dir(p) {
						match = true
					}
				}
				if d.ID == "amplifier-unified" && filepath.Dir(event.Name) == unifiedSettingsDir() {
					match = true
				}
				if match {
					dirty[d.ID] = true
				}
			}
			debounce.Reset(150 * time.Millisecond)
		case <-watchErrors:
			for _, d := range libraryAgents {
				dirty[d.ID] = true
			}
			debounce.Reset(time.Second)
		case <-ticker.C:
			s.reloadLibraryIntents()
			for _, d := range libraryAgents {
				reconcile(d.ID)
			}
		case <-debounce.C:
			for id := range dirty {
				reconcile(id, true)
			}
			dirty = map[string]bool{}
		}
	}
}

type libraryState struct {
	Agents   []libraryAgent   `json:"agents"`
	Choices  []libraryChoice  `json:"choices"`
	Epoch    string           `json:"epoch"`
	Sequence uint64           `json:"sequence"`
	Full     bool             `json:"full"`
	Favorite *libraryFavorite `json:"favorite"`
}
type libraryChoice struct {
	Harness  string `json:"harness"`
	Provider string `json:"provider"`
}

func (s *Server) libraryStateSnapshot(id string) libraryState {
	l := s.agentLibrary
	l.mu.Lock()
	defer l.mu.Unlock()
	result := []libraryAgent{}
	for _, d := range libraryAgents {
		if id != "" && id != d.ID {
			continue
		}
		a := *l.records[d.ID]
		if a.refresh != nil && a.refresh.key == a.Revision {
			select {
			case <-a.refresh.done:
			default:
				a.Checking = true
			}
		}
		if a.check != nil && a.check.key == a.Revision {
			select {
			case <-a.check.done:
			default:
				a.Checking = true
			}
		}
		if a.Operation != nil {
			op := *a.Operation
			op.OutputAvailable = len(op.output) > 0 && op.outputPane == op.Pane
			op.CanRestartAuth = libraryAuthInterrupted(a.ID, &op)
			a.Operation = &op
		}
		a.Recovery = libraryRecoveryFor(&a, l.favorite)
		result = append(result, a)
	}
	l.sequence++
	choices := []libraryChoice{}
	for _, d := range libraryAgents {
		a := l.records[d.ID]
		if a.Installation != "present" || !a.Enabled || a.Uncertainty != "" {
			continue
		}
		provider := map[string]string{"codex": "openai", "claude": "anthropic", "copilot": "github"}[d.ID]
		if provider == "" {
			provider = "configured"
		}
		choices = append(choices, libraryChoice{Harness: d.ID, Provider: provider})
	}
	var favorite *libraryFavorite
	if l.favorite != nil {
		copy := *l.favorite
		favorite = &copy
	}
	return libraryState{Agents: result, Choices: choices, Epoch: l.epoch, Sequence: l.sequence, Full: id == "", Favorite: favorite}
}
func (s *Server) handleAgentLibrary(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, 200, s.libraryStateSnapshot(r.PathValue("harness")))
}

// A metadata-only stream keeps every open picker current. It never starts a
// harness, checks authentication or queries a registry. Sequence numbers are
// assigned with the snapshot lock so delayed HTTP responses cannot undo events.
func (s *Server) handleAgentLibraryEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "Streaming unavailable", 500)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	var previous []byte
	lastSent := time.Now()
	for {
		state := s.libraryStateSnapshot("")
		facts, _ := json.Marshal(struct {
			Agents   []libraryAgent
			Favorite *libraryFavorite
		}{state.Agents, state.Favorite})
		if !bytes.Equal(previous, facts) {
			data, _ := json.Marshal(state)
			if _, err := fmt.Fprintf(w, "data: %s\n\n", data); err != nil {
				return
			}
			flusher.Flush()
			previous = facts
			lastSent = time.Now()
		} else if time.Since(lastSent) >= 15*time.Second {
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
			lastSent = time.Now()
		}
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Server) checkLibraryAgent(parent context.Context, id string, force bool) bool {
	if s.agentLibrary == nil {
		return s.inspectNewChatHarness(parent, id)
	}
	s.reconcileLibraryAgent(id, true)
	// Readiness can be rechecked while its cheap metadata hints keep changing.
	// Capture effective Codex authority outside the library lock; rendering the
	// library itself must remain cheap and must never launch a native probe.
	var identity sdkRuntimeIdentity
	defaults := ""
	if id == "codex" {
		identity = sdkRuntimeAdmissionIdentityContext(parent, id)
		defaults = runtimeIdentityDigest(s.aiHarnessDefault(id))
	}
	l := s.agentLibrary
	l.mu.Lock()
	a := l.records[id]
	if a == nil {
		l.mu.Unlock()
		return s.inspectNewChatHarness(parent, id)
	}
	if !a.Enabled || a.Installation != "present" || a.Uncertainty != "" {
		l.mu.Unlock()
		return false
	}
	compatibleCheck := func(c *libraryCheck) bool {
		if c == nil || c.runtimeRevision != a.RuntimeRevision {
			return false
		}
		if id != "codex" {
			return c.key == a.Revision
		}
		return identity.Known && c.identity == identity && c.defaults == defaults && c.authority == a.Revision-a.localFactsRevision
	}
	if c := a.check; compatibleCheck(c) {
		l.mu.Unlock()
		select {
		case <-c.done:
			return c.ready
		case <-parent.Done():
			return false
		}
	}
	cacheCurrent := id != "codex" || identity.Known && a.checkedIdentity == identity && a.checkedDefaults == defaults && a.checkedAuthority == a.Revision-a.localFactsRevision
	if !force && cacheCurrent && !a.CheckedAt.IsZero() && time.Since(a.CheckedAt) < 5*time.Minute {
		ready := a.Ready
		l.mu.Unlock()
		return ready
	}
	c := &libraryCheck{key: a.Revision, runtimeRevision: a.RuntimeRevision, done: make(chan struct{}), identity: identity, defaults: defaults, authority: a.Revision - a.localFactsRevision}
	a.check = c
	l.mu.Unlock()
	// The request's observation lifetime never owns shared work.
	go func() {
		defer func() {
			l.mu.Lock()
			if a.check == c {
				a.check = nil
			}
			close(c.done)
			l.mu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		// Catalog-backed adapters acquire the shared budget in discovery,
		// after deduplication. Holding a slot while joining a queued discovery
		// could otherwise deadlock two clients against the same two slots.
		if id != "antigravity" && id != "pi" && id != "deepseek" {
			select {
			case l.slots <- struct{}{}:
				defer func() { <-l.slots }()
			case <-ctx.Done():
				return
			}
			ctx = context.WithValue(ctx, libraryCheckSlot{}, true)
		}
		ready := s.inspectNewChatHarness(ctx, id)
		var currentIdentity sdkRuntimeIdentity
		currentDefaults := ""
		if id == "codex" {
			currentIdentity = sdkRuntimeAdmissionIdentityContext(ctx, id)
			currentDefaults = runtimeIdentityDigest(s.aiHarnessDefault(id))
			// This is a bounded read-only authentication recheck, before any
			// chat/input admission. It never retries an input or native action.
			if !ready && currentIdentity.Known && currentIdentity == c.identity && currentDefaults == c.defaults && ctx.Err() == nil {
				ready = s.inspectNewChatHarness(ctx, id)
				currentIdentity = sdkRuntimeAdmissionIdentityContext(ctx, id)
				currentDefaults = runtimeIdentityDigest(s.aiHarnessDefault(id))
			}
		}
		s.reconcileLibraryAgent(id)
		l.mu.Lock()
		defer l.mu.Unlock()
		a := l.records[id]
		if a.check != c {
			return
		}
		if id == "codex" {
			// Local-fact revisions alone are only invalidation hints. A real
			// account/config/executable/default or explicit control change
			// still rejects the old observation, including disable/enable ABA.
			if !currentIdentity.Known || currentIdentity != c.identity || currentDefaults != c.defaults || c.authority != a.Revision-a.localFactsRevision || !a.Enabled || a.Installation != "present" || a.Uncertainty != "" {
				return
			}
			a.checkedIdentity, a.checkedDefaults, a.checkedAuthority = currentIdentity, currentDefaults, c.authority
		} else if a.Revision != c.key {
			return
		}
		a.CheckedAt = time.Now().UTC()
		c.ready = ready
		a.Ready = ready
		a.Auth = "pending"
		if ready {
			if id == "codex" || id == "claude" || id == "copilot" {
				a.Auth = "verified"
			} else {
				a.Auth = "unknown"
			}
			if a.errorLayer != "runtime" {
				a.Error = ""
				a.errorLayer = ""
			}
		}
	}()
	select {
	case <-c.done:
		return c.ready
	case <-parent.Done():
		return false
	}
}
func (s *Server) handleAgentLibraryAction(w http.ResponseWriter, r *http.Request) {
	if s.connectionSetupOwner(w, r) == "" {
		return
	}
	id, action := r.PathValue("harness"), r.PathValue("action")
	forceSetup := action == "setup"
	if forceSetup {
		action = "enable"
	}
	if _, ok := libraryDefinition(id); !ok {
		http.NotFound(w, r)
		return
	}
	if id == "amplifier-unified" && (forceSetup || action == "install" || action == "reinstall" || action == "update") {
		if settings, err := readUnifiedSettings(); err == nil && settings.Mode == "existing" {
			http.Error(w, "This agent uses an existing Amplifier host. Use its connection settings to finish setup.", http.StatusConflict)
			return
		}
	}
	if action == "favorite" {
		if err := s.startLibraryFavorite(id); err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		s.handleAgentLibrary(w, r)
		return
	}
	if action == "retry-setup" {
		if err := s.retryLibrarySetup(r.Context(), id, r.Header.Get("X-Chiso-Operation")); err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		s.handleAgentLibrary(w, r)
		return
	}
	if action == "restart-auth" {
		if err := s.restartLibraryAuth(r.Context(), id, r.Header.Get("X-Chiso-Operation")); err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		s.handleAgentLibrary(w, r)
		return
	}
	if (action == "update" || action == "reinstall") && (s.libraryHasActiveChats(id) || s.libraryHasProtectedSetup(id)) {
		http.Error(w, "Finish active agent work before changing this installation", http.StatusConflict)
		return
	}
	if action == "enable" || action == "disable" {
		s.reconcileLibraryAgent(id, true)
		l := s.agentLibrary
		l.mu.Lock()
		a := l.records[id]
		if libraryOperationPending(a.Operation) && !a.Operation.AuthConfirmed {
			same := a.Enabled == (action == "enable")
			l.mu.Unlock()
			if same {
				s.handleAgentLibrary(w, r)
			} else {
				http.Error(w, "Agent operation is still running", 409)
			}
			return
		}
		if a.Installation != "present" {
			l.mu.Unlock()
			http.Error(w, "Installation has not been confirmed", 409)
			return
		}
		enabled := action == "enable"
		if a.Enabled == enabled {
			l.mu.Unlock()
			if enabled {
				if forceSetup {
					s.startLibraryOperation(r.Context(), id, "auth")
				} else {
					s.prepareLibraryAgent(r.Context(), id)
				}
			}
			s.handleAgentLibrary(w, r)
			return
		}
		prior, had := l.intents[id]
		l.intents[id] = enabled
		if err := l.saveIntentsLocked(); err != nil {
			if had {
				l.intents[id] = prior
			} else {
				delete(l.intents, id)
			}
			l.mu.Unlock()
			http.Error(w, "Could not save enabled intent", 500)
			return
		}
		a.Enabled = enabled
		a.Revision++
		l.mu.Unlock()
		if enabled {
			s.sdkChats.setRuntimeStopped(id == "amplifier", false)
			if forceSetup {
				s.startLibraryOperation(r.Context(), id, "auth")
			} else {
				s.prepareLibraryAgent(r.Context(), id)
			}
		}
	} else if action == "refresh" {
		l := s.agentLibrary
		l.mu.Lock()
		pending := libraryOperationPending(l.records[id].Operation) && !l.records[id].Operation.AuthConfirmed
		l.mu.Unlock()
		if !pending {
			s.refreshLibraryAgent(r.Context(), id)
		} else {
			// Reconcile the existing handle, never start another setup to
			// resolve a missing acknowledgement.
			s.reconcileLibraryAgent(id, true)
			s.wakeLibraryOperationRecovery(id)
		}
	} else if action == "install" || action == "update" || action == "reinstall" {
		target := r.Header.Get("X-Chiso-Update-Target")
		if id == "codex" && action == "update" {
			l := s.agentLibrary
			l.mu.Lock()
			valid := target != "" && target == l.records[id].UpdateTarget && l.records[id].UpdateAvailable
			l.mu.Unlock()
			if !valid {
				http.Error(w, "The selected Codex update changed; refresh Codex before updating", http.StatusConflict)
				return
			}
		}
		s.startLibraryOperation(r.Context(), id, action, target)
	} else {
		http.NotFound(w, r)
		return
	}
	s.handleAgentLibrary(w, r)
}
func (s *Server) refreshLibraryAgent(ctx context.Context, id string) {
	s.reconcileLibraryAgent(id, true)
	l := s.agentLibrary
	l.mu.Lock()
	a := l.records[id]
	if f := a.refresh; f != nil && f.key == a.Revision {
		l.mu.Unlock()
		select {
		case <-f.done:
		case <-ctx.Done():
		}
		return
	}
	f := &libraryCheck{key: a.Revision, done: make(chan struct{})}
	a.refresh = f
	l.mu.Unlock()
	s.sdkChats.reads.invalidateOperation(id + ":catalog")
	go func() {
		defer func() {
			l.mu.Lock()
			if a.refresh == f {
				a.refresh = nil
			}
			close(f.done)
			l.mu.Unlock()
		}()
		bound := 50 * time.Second
		if id == "codex" {
			bound = 120 * time.Second
		}
		checkCtx, cancel := context.WithTimeout(context.Background(), bound)
		defer cancel()
		s.checkLibraryAgent(checkCtx, id, true)
		s.refreshLibraryVersion(checkCtx, id)
	}()
	select {
	case <-f.done:
	case <-ctx.Done():
	}
}
func (s *Server) refreshLibraryVersion(ctx context.Context, id string) {
	if id == "crush" {
		s.agentLibrary.mu.Lock()
		s.agentLibrary.records[id].Version = "04b3db339972"
		s.agentLibrary.mu.Unlock()
		return
	}

	// Version work has its own coordinator/cache and never gates readiness.
	l := s.agentLibrary
	l.mu.Lock()
	revision := l.records[id].Revision
	l.mu.Unlock()
	version := s.agentVersions.refreshOne(ctx, id)
	l.mu.Lock()
	defer l.mu.Unlock()
	a := l.records[id]
	if a.Revision != revision {
		return
	}
	if version.Version != "" {
		a.Version = version.Version
	}
	if version.LatestVersion != "" || id == "codex" {
		a.LatestVersion = version.LatestVersion
	}
	a.UpdateError = version.UpdateError
	a.UpdateTarget = version.UpdateTarget
	a.UpdateAvailable = version.UpdateAvailable
}
func (s *Server) prepareLibraryAgent(ctx context.Context, id string) {
	if s.checkLibraryAgent(ctx, id, false) {
		return
	}
	l := s.agentLibrary
	l.mu.Lock()
	uncertain := l.records[id].Uncertainty != ""
	discovery := l.records[id].discoveryError
	l.mu.Unlock()
	if uncertain {
		return
	}
	if s.sdkChats.reads.pendingOperation(id+":catalog") || libraryRuntimeDependencyFailure(discovery) {
		return
	}
	if id == "amplifier-unified" {
		if settings, err := readUnifiedSettings(); err == nil && settings.Mode == "existing" {
			l.mu.Lock()
			a := l.records[id]
			a.Error = "Configured Amplifier host could not confirm readiness"
			a.errorLayer = "connection"
			a.Revision++
			l.mu.Unlock()
			return
		}
	}
	s.startLibraryOperation(ctx, id, "auth")
}
func (s *Server) registerAgentLibrary(protect func(http.Handler) http.Handler) {
	s.mux.Handle("POST /api/ai/library/reconcile", protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.connectionRequestMutation(w, r) {
			return
		}
		select {
		case s.agentLibrary.wake <- "*":
		default:
		}
		w.WriteHeader(http.StatusAccepted)
	})))
	s.mux.Handle("GET /api/ai/library", protect(http.HandlerFunc(s.handleAgentLibrary)))
	s.mux.Handle("GET /api/ai/library/events", protect(http.HandlerFunc(s.handleAgentLibraryEvents)))
	s.mux.Handle("GET /api/ai/library/{harness}", protect(http.HandlerFunc(s.handleAgentLibrary)))
	s.mux.Handle("POST /api/ai/library/{harness}/{action}", protect(http.HandlerFunc(s.handleAgentLibraryAction)))
	s.mux.Handle("GET /api/ai/library/{harness}/terminal", protect(http.HandlerFunc(s.handleAgentLibraryTerminal)))
}

func (s *Server) libraryAgentOffered(id string) bool {
	if s.agentLibrary == nil {
		return false
	}
	l := s.agentLibrary
	l.mu.Lock()
	defer l.mu.Unlock()
	a := l.records[id]
	return a != nil && a.Installation == "present" && a.Enabled && a.Uncertainty == ""
}

func (s *Server) reloadLibraryIntents() {
	l := s.agentLibrary
	l.mu.Lock()
	defer l.mu.Unlock()
	data, err := os.ReadFile(l.path)
	if err != nil {
		return
	}
	values := map[string]bool{}
	if json.Unmarshal(data, &values) != nil {
		return
	}
	for id, value := range values {
		if a := l.records[id]; a != nil && a.Enabled != value {
			a.Enabled = value
			a.Revision++
			a.CheckedAt = time.Time{}
		}
	}
	l.intents = values
}

func libraryFileID(info os.FileInfo) uint64 {
	value := reflect.ValueOf(info.Sys())
	if value.IsValid() && value.Kind() == reflect.Pointer {
		if ino := value.Elem().FieldByName("Ino"); ino.IsValid() && ino.CanUint() {
			return ino.Uint()
		}
	}
	return 0
}
func (s *Server) recordLibraryEvent(event sdkEvent) {
	if event.Type != "error" && event.Type != "turn.started" && event.Type != "turn.completed" {
		return
	}
	h := s.sdkChats
	h.mu.Lock()
	chat := h.chats[event.SessionID]
	id := event.Harness
	if chat != nil {
		id = chat.Harness
	}
	h.mu.Unlock()
	l := s.agentLibrary
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	a := l.records[id]
	if a == nil {
		return
	}
	if event.Type == "error" {
		a.Error = "The agent reported a chat runtime failure"
		a.errorLayer = "runtime"
		a.Revision++
		a.CheckedAt = time.Time{}
		a.Ready = false
		a.Runtime = "failed"
	}
	if event.Type == "turn.completed" && a.errorLayer == "runtime" && !event.Failed {
		a.Error = ""
		a.errorLayer = ""
		a.Runtime = "stopped"
	}
	if event.Type == "turn.started" {
		a.Runtime = "running"
	}
}
