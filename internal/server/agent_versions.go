package server

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Selected-only version metadata, independent of readiness and list rendering.
var codingAgentVersions = []struct {
	harness, executable, npmPackage string
}{
	{"codex", "codex", "@openai/codex"},
	{"claude", "claude", "@anthropic-ai/claude-code"},
	{"copilot", "copilot", "@github/copilot"},
	{"opencode", "opencode", "@opencode/cli"},
	{"pi", "pi", "@earendil-works/pi-coding-agent"},
	{"deepseek", "dsh", "@deepseek-ai/dsh"},
	{"amplifier", "amplifier", ""}, // Installed from Git; no comparable registry version.
}

var agentSemver = regexp.MustCompile(`\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?`)

type codingAgentVersion struct {
	Harness         string `json:"harness"`
	Installed       bool   `json:"installed"`
	Version         string `json:"version,omitempty"`
	InstallMethod   string `json:"installMethod,omitempty"`
	UpdateError     string `json:"updateError,omitempty"`
	UpdateTarget    string `json:"-"`
	LatestVersion   string `json:"latestVersion,omitempty"`
	UpdateAvailable bool   `json:"updateAvailable"`
	CheckedAt       string `json:"checkedAt"`
}

type codingAgentVersionCache struct {
	mu           sync.RWMutex
	refreshMu    sync.Mutex
	agents       []codingAgentVersion
	disabled     bool
	registry     map[string]*agentRegistryCheck
	flights      map[string]*agentVersionFlight
	fingerprints map[string]string
	generations  map[string]uint64
	slots        chan struct{}
}

// registry is accessed only during refresh, under refreshMu. Each worker owns
// one package's state; separate packages can fail and recover independently.
type agentRegistryCheck struct {
	mu          sync.Mutex
	nextAttempt time.Time
	backoff     time.Duration
}

func (c *codingAgentVersionCache) snapshot() []codingAgentVersion {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return append([]codingAgentVersion{}, c.agents...)
}

// Retained for older callers; version discovery is selected-only.
func (c *codingAgentVersionCache) run(ctx context.Context) { <-ctx.Done() }

// Deprecated catalog refresh deliberately performs no process/network work.
func (c *codingAgentVersionCache) refresh(ctx context.Context) {}

func (c *codingAgentVersionCache) inspectCodingAgent(ctx context.Context, harness, executable, npmPackage string) codingAgentVersion {
	status := codingAgentVersion{Harness: harness, CheckedAt: time.Now().UTC().Format(time.RFC3339)}
	if harness == "crush" {
		status.Installed = true
		status.Version = "embedded-04b3db339972"
		status.InstallMethod = "bundled"
		return status
	}
	if d, ok := libraryDefinition(harness); ok {
		executable = libraryCommand(d)
	}
	path, err := sdkExecutablePath(executable)
	if harness == "antigravity" {
		if resolved := antigravityCLIPath(); resolved != "" {
			if found, findErr := sdkExecutablePath(resolved); findErr == nil {
				path, err = found, nil
			}
		}
	}
	if harness == "opencode" {
		if selectedPath, selectedVersion, selectedErr := sdkOpenCodeExecutable(ctx); selectedErr == nil {
			path, status.Version, err = selectedPath, selectedVersion, nil
		}
	}
	if err == nil {
		status.Installed = true
		if harness == "codex" {
			status.InstallMethod = codexInstallMethod(path)
		}
		if status.Version == "" {
			probe := cachedAgentVersion
			if harness == "codex" {
				probe = cachedCodexVersion
			}
			if version, err := probe(ctx, path); err == nil {
				status.Version = version
			}
		}
	}
	if harness == "antigravity" && status.Installed && !c.disabled {
		status.LatestVersion = c.latestAntigravityVersion(ctx)
		status.UpdateAvailable = olderAgentVersion(status.Version, status.LatestVersion)
		return status
	}
	if harness == "codex" && status.Installed && !c.disabled {
		target, err := resolveCodexUpdate(ctx, path, status.Version)
		if err != nil {
			status.UpdateError = err.Error()
		} else {
			status.LatestVersion = codexReleaseVersion(target.Version)
			status.UpdateTarget = target.token()
			status.UpdateAvailable = olderAgentVersion(codexReleaseVersion(status.Version), status.LatestVersion)
		}
		return status
	}
	if npmPackage != "" && !c.disabled {
		status.LatestVersion = c.latestNPMPackageVersion(ctx, npmPackage)
		status.UpdateAvailable = status.Installed && olderAgentVersion(status.Version, status.LatestVersion)
	}
	return status
}

func (c *codingAgentVersionCache) latestAntigravityVersion(ctx context.Context) string {
	const key = "antigravity:github-release"
	c.refreshMu.Lock()
	if c.registry == nil {
		c.registry = map[string]*agentRegistryCheck{}
	}
	check := c.registry[key]
	if check == nil {
		check = &agentRegistryCheck{}
		c.registry[key] = check
	}
	c.refreshMu.Unlock()
	check.mu.Lock()
	defer check.mu.Unlock()
	if time.Now().Before(check.nextAttempt) {
		return ""
	}
	version, err := queryAntigravityReleaseVersion(ctx)
	if ctx.Err() != nil {
		return ""
	}
	if err == nil {
		check.nextAttempt = time.Time{}
		check.backoff = 0
		return version
	}
	if check.backoff == 0 {
		log.Printf("agent updates: antigravity release check failed; backing off (up to 24h)")
		check.backoff = time.Hour
	} else {
		check.backoff = min(check.backoff*2, 24*time.Hour)
	}
	check.nextAttempt = time.Now().Add(check.backoff)
	return ""
}

func queryAntigravityReleaseVersion(ctx context.Context) (string, error) {
	requestCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(requestCtx, http.MethodHead, "https://github.com/google-antigravity/antigravity-cli/releases/latest", nil)
	if err != nil {
		return "", err
	}
	client := &http.Client{
		Timeout: 10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 300 || resp.StatusCode >= 400 {
		return "", errors.New("unexpected release redirect status")
	}
	loc := resp.Header.Get("Location")
	const marker = "/releases/tag/"
	idx := strings.LastIndex(loc, marker)
	if idx < 0 {
		return "", errors.New("release tag missing from redirect")
	}
	version := strings.TrimPrefix(strings.TrimSpace(loc[idx+len(marker):]), "v")
	if version == "" || agentSemver.FindString(version) != version {
		return "", errors.New("invalid antigravity release version")
	}
	return version, nil
}

func (c *codingAgentVersionCache) latestNPMPackageVersion(ctx context.Context, packageName string) string {
	c.refreshMu.Lock()
	check := c.registry[packageName]
	c.refreshMu.Unlock()
	check.mu.Lock()
	defer check.mu.Unlock()
	if time.Now().Before(check.nextAttempt) {
		return ""
	}
	version, err := queryNPMPackageVersion(ctx, packageName)
	if ctx.Err() != nil {
		return ""
	}
	if err == nil {
		check.nextAttempt = time.Time{}
		check.backoff = 0
		return version
	}
	if check.backoff == 0 {
		// Do not log npm output: it may contain registry credentials or private URLs.
		log.Printf("agent updates: npm metadata check failed for %s; backing off (up to 24h)", packageName)
		check.backoff = time.Hour
	} else {
		check.backoff = min(check.backoff*2, 24*time.Hour)
	}
	check.nextAttempt = time.Now().Add(check.backoff)
	return ""
}

func queryNPMPackageVersion(ctx context.Context, packageName string) (string, error) {
	requestCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	npm, err := sdkExecutablePath("npm")
	if err != nil {
		return "", err
	}
	// Match install -g: project npmrc files must not redirect update discovery
	// away from the user/global mirror used by the installer. npm owns scoped
	// registry selection, authentication, TLS and proxy configuration.
	// Bound each attempt; our cache owns retries rather than npm's retry loop.
	cmd := exec.CommandContext(requestCtx, npm, "--global", "view", packageName, "version", "--json", "--fetch-retries=0", "--fetch-timeout=10000", "--update-notifier=false")
	output, err := cmd.Output()
	if err != nil {
		return "", err
	}
	var version string
	if json.Unmarshal(output, &version) != nil || agentSemver.FindString(version) != version || version == "" {
		return "", errors.New("npm returned an invalid version")
	}
	return version, nil
}

func olderAgentVersion(current, latest string) bool {
	current = strings.TrimPrefix(current, "v")
	latest = strings.TrimPrefix(latest, "v")
	if current == "" || latest == "" || agentSemver.FindString(current) != current || agentSemver.FindString(latest) != latest {
		return false
	}
	currentParts := strings.SplitN(strings.SplitN(current, "+", 2)[0], "-", 2)
	latestParts := strings.SplitN(strings.SplitN(latest, "+", 2)[0], "-", 2)
	currentNumbers := strings.Split(currentParts[0], ".")
	latestNumbers := strings.Split(latestParts[0], ".")
	for i := range 3 {
		a, _ := strconv.Atoi(currentNumbers[i])
		b, _ := strconv.Atoi(latestNumbers[i])
		if a != b {
			return a < b
		}
	}
	if len(currentParts) == 1 {
		return false
	}
	if len(latestParts) == 1 {
		return true
	}
	a, b := strings.Split(currentParts[1], "."), strings.Split(latestParts[1], ".")
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] == b[i] {
			continue
		}
		an, bn := true, true
		for _, c := range a[i] {
			if c < '0' || c > '9' {
				an = false
			}
		}
		for _, c := range b[i] {
			if c < '0' || c > '9' {
				bn = false
			}
		}
		if an && bn {
			if len(a[i]) != len(b[i]) {
				return len(a[i]) < len(b[i])
			}
			return a[i] < b[i]
		}
		if an != bn {
			return an
		}
		return a[i] < b[i]
	}
	return len(a) < len(b)
}

func (s *Server) handleCodingAgentVersions(w http.ResponseWriter, _ *http.Request) {
	writeSDKJSON(w, http.StatusOK, map[string]any{"agents": s.agentVersions.snapshot()})
}

func (s *Server) handleCodingAgentVersionRefresh(w http.ResponseWriter, r *http.Request) {
	harness := r.URL.Query().Get("harness")
	if _, ok := libraryDefinition(harness); !ok {
		http.Error(w, "Select an agent to refresh", http.StatusBadRequest)
		return
	}
	writeSDKJSON(w, http.StatusOK, map[string]any{"agents": []codingAgentVersion{s.agentVersions.refreshOne(r.Context(), harness)}})
}

// refreshOne coalesces metadata independently of readiness. No list endpoint or
// startup timer calls this path. Failures retain previously verified versions.
type agentVersionFlight struct {
	done  chan struct{}
	value codingAgentVersion
}

// A failed selected operation invalidates both its cached offer and any older
// in-flight result. The next explicit refresh verifies metadata again.
func (c *codingAgentVersionCache) invalidate(harness string) {
	c.refreshMu.Lock()
	defer c.refreshMu.Unlock()
	if c.generations == nil {
		c.generations = map[string]uint64{}
	}
	c.generations[harness]++
	delete(c.fingerprints, harness)
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range c.agents {
		if c.agents[i].Harness == harness {
			c.agents[i].LatestVersion = ""
			c.agents[i].UpdateTarget = ""
			c.agents[i].UpdateAvailable = false
			c.agents[i].CheckedAt = ""
		}
	}
}

func (c *codingAgentVersionCache) refreshOne(ctx context.Context, harness string) codingAgentVersion {
	d, ok := libraryDefinition(harness)
	if !ok {
		return codingAgentVersion{}
	}
	_, _, key, _ := libraryLocalFacts(d)
	c.refreshMu.Lock()
	if c.flights == nil {
		c.flights = map[string]*agentVersionFlight{}
		c.fingerprints = map[string]string{}
		if c.slots == nil {
			c.slots = make(chan struct{}, 2)
		}
	}
	if c.registry == nil {
		c.registry = map[string]*agentRegistryCheck{}
	}
	generation := c.generations[harness]
	flightKey := harness + ":" + key + ":" + strconv.FormatUint(generation, 10)
	if f := c.flights[flightKey]; f != nil {
		c.refreshMu.Unlock()
		select {
		case <-f.done:
			return f.value
		case <-ctx.Done():
			return codingAgentVersion{}
		}
	}
	var previous codingAgentVersion
	c.mu.RLock()
	for _, v := range c.agents {
		if v.Harness == harness {
			previous = v
			break
		}
	}
	c.mu.RUnlock()
	if at, err := time.Parse(time.RFC3339, previous.CheckedAt); err == nil && time.Since(at) < 30*time.Second && c.fingerprints[harness] == key {
		c.refreshMu.Unlock()
		return previous
	}
	var command, pkg string
	for _, info := range codingAgentVersions {
		if info.harness == harness {
			command, pkg = info.executable, info.npmPackage
			break
		}
	}
	if command == "" {
		command = d.Command
	}
	if c.registry[pkg] == nil {
		c.registry[pkg] = &agentRegistryCheck{}
	}
	f := &agentVersionFlight{done: make(chan struct{})}
	c.flights[flightKey] = f
	c.refreshMu.Unlock()
	go func() {
		defer func() {
			c.refreshMu.Lock()
			if c.flights[flightKey] == f {
				delete(c.flights, flightKey)
			}
			c.refreshMu.Unlock()
			close(f.done)
		}()
		bound := 25 * time.Second
		if harness == "codex" {
			bound = 90 * time.Second
		}
		checkCtx, cancel := context.WithTimeout(context.Background(), bound)
		defer cancel()
		select {
		case c.slots <- struct{}{}:
			defer func() { <-c.slots }()
		case <-checkCtx.Done():
			return
		}
		// One flight per harness; registry keys are not shared between supported entries.
		current := c.inspectCodingAgent(checkCtx, harness, command, pkg)
		if current.Version == "" {
			current.Version = previous.Version
		}
		if current.LatestVersion == "" && harness != "codex" {
			current.LatestVersion = previous.LatestVersion
		}
		current.UpdateAvailable = current.Installed && current.UpdateError == "" && olderAgentVersion(codexReleaseVersion(current.Version), current.LatestVersion)
		_, _, latestKey, _ := libraryLocalFacts(d)
		c.refreshMu.Lock()
		defer c.refreshMu.Unlock()
		if latestKey != key || c.generations[harness] != generation {
			return
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		found := false
		for i, v := range c.agents {
			if v.Harness == harness {
				c.agents[i] = current
				found = true
				break
			}
		}
		if !found {
			c.agents = append(c.agents, current)
		}
		c.fingerprints[harness] = key
		f.value = current
	}()
	select {
	case <-f.done:
		return f.value
	case <-ctx.Done():
		return previous
	}
}
