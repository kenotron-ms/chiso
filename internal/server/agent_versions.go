package server

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The installer is interactive, but these checks only inspect installed CLIs
// and package metadata through the configured package manager. They run even
// when no settings page is open.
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
	LatestVersion   string `json:"latestVersion,omitempty"`
	UpdateAvailable bool   `json:"updateAvailable"`
	CheckedAt       string `json:"checkedAt"`
}

type codingAgentVersionCache struct {
	mu        sync.RWMutex
	refreshMu sync.Mutex
	agents    []codingAgentVersion
	disabled  bool
	registry  map[string]*agentRegistryCheck
}

// registry is accessed only during refresh, under refreshMu. Each worker owns
// one package's state; separate packages can fail and recover independently.
type agentRegistryCheck struct {
	nextAttempt time.Time
	backoff     time.Duration
}

func (c *codingAgentVersionCache) snapshot() []codingAgentVersion {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return append([]codingAgentVersion(nil), c.agents...)
}

func (c *codingAgentVersionCache) run(ctx context.Context) {
	c.refresh(ctx)
	ticker := time.NewTicker(15 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.refresh(ctx)
		}
	}
}

func (c *codingAgentVersionCache) refresh(ctx context.Context) {
	c.refreshMu.Lock()
	defer c.refreshMu.Unlock()
	agents := make([]codingAgentVersion, len(codingAgentVersions))
	if c.registry == nil {
		c.registry = make(map[string]*agentRegistryCheck)
	}
	for _, info := range codingAgentVersions {
		if c.registry[info.npmPackage] == nil {
			c.registry[info.npmPackage] = &agentRegistryCheck{}
		}
	}
	var workers sync.WaitGroup
	for i, info := range codingAgentVersions {
		workers.Add(1)
		go func() {
			defer workers.Done()
			agents[i] = c.inspectCodingAgent(ctx, info.harness, info.executable, info.npmPackage)
		}()
	}
	workers.Wait()
	if ctx.Err() != nil {
		return
	}
	c.mu.Lock()
	c.agents = agents
	c.mu.Unlock()
}

func (c *codingAgentVersionCache) inspectCodingAgent(ctx context.Context, harness, executable, npmPackage string) codingAgentVersion {
	status := codingAgentVersion{Harness: harness, CheckedAt: time.Now().UTC().Format(time.RFC3339)}
	path, err := sdkExecutablePath(executable)
	if harness == "opencode" {
		if v2Path, v2Version, v2Err := sdkOpenCodeV2Executable(ctx); v2Err == nil {
			path, status.Version, err = v2Path, v2Version, nil
		}
	}
	if err == nil {
		status.Installed = true
		if harness == "codex" {
			if target, err := filepath.EvalSymlinks(path); err == nil && strings.Contains(filepath.ToSlash(target), "/.codex/packages/standalone/") {
				status.InstallMethod = "standalone"
			} else {
				status.InstallMethod = "npm"
			}
		}
		if status.Version == "" {
			commandCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			cmd := exec.CommandContext(commandCtx, path, "--version")
			cmd.Dir = os.TempDir()
			output, err := cmd.CombinedOutput()
			cancel()
			if err == nil {
				status.Version = agentSemver.FindString(string(output))
			}
		}
		if harness == "opencode" && !strings.HasPrefix(status.Version, "2.") {
			status.Installed = false
		}
	}
	if npmPackage != "" && !c.disabled {
		status.LatestVersion = c.latestNPMPackageVersion(ctx, npmPackage)
		status.UpdateAvailable = status.Installed && olderAgentVersion(status.Version, status.LatestVersion)
	}
	return status
}

func (c *codingAgentVersionCache) latestNPMPackageVersion(ctx context.Context, packageName string) string {
	check := c.registry[packageName]
	if time.Now().Before(check.nextAttempt) {
		return ""
	}
	version, err := queryNPMPackageVersion(ctx, packageName)
	if ctx.Err() != nil {
		return ""
	}
	if err == nil {
		*check = agentRegistryCheck{}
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
	// Inherit cwd and environment, just like npm installs. npm owns registry
	// selection (including scopes), authentication, TLS and proxy configuration.
	// Bound each attempt; our cache owns retries rather than npm's retry loop.
	cmd := exec.CommandContext(requestCtx, npm, "view", packageName, "version", "--json", "--fetch-retries=0", "--fetch-timeout=10000", "--update-notifier=false")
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
	return strings.Contains(current, "-") && !strings.Contains(latest, "-")
}

func (s *Server) handleCodingAgentVersions(w http.ResponseWriter, _ *http.Request) {
	writeSDKJSON(w, http.StatusOK, map[string]any{"agents": s.agentVersions.snapshot()})
}

func (s *Server) handleCodingAgentVersionRefresh(w http.ResponseWriter, r *http.Request) {
	s.agentVersions.refresh(r.Context())
	if r.Context().Err() != nil {
		http.Error(w, "scan cancelled", http.StatusServiceUnavailable)
		return
	}
	s.handleCodingAgentVersions(w, r)
}
