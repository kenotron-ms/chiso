package server

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type agentVersionProbe struct {
	done    chan struct{}
	version string
	err     error
	at      time.Time
}

var agentVersionProbes = struct {
	sync.Mutex
	entries map[string]*agentVersionProbe
}{entries: map[string]*agentVersionProbe{}}

// Compatibility and version metadata share the same selected executable probe.
// No rendering/background path calls this. File identity invalidates an update
// immediately; errors expire quickly, while registry failures remain separate.
func cachedAgentVersion(ctx context.Context, path string) (string, error) {
	return cachedAgentVersionWithin(ctx, path, 4*time.Second, agentSemver.FindString)
}

// Real Mac/Rosetta observations show the supported npm wrapper returning a
// version after 12-31s. Keep a finite Codex bound without slowing other agents.
func cachedCodexVersion(ctx context.Context, path string) (string, error) {
	return cachedAgentVersionWithin(ctx, path, 45*time.Second, codexReportedVersion)
}
func cachedAgentVersionWithin(ctx context.Context, path string, bound time.Duration, parse func(string) string) (string, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(absolute)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return "", err
	}
	key := fmt.Sprintf("%s:%s:%v:%d:%d:%d:%d", absolute, resolved, info.Mode(), info.Size(), info.ModTime().UnixNano(), libraryFileID(info), bound)
	cache := &agentVersionProbes
	cache.Lock()
	if previous := cache.entries[key]; previous != nil {
		select {
		case <-previous.done:
			age := time.Since(previous.at)
			if (previous.err == nil && age < 30*time.Second) || (previous.err != nil && age < time.Second) {
				cache.Unlock()
				return previous.version, previous.err
			}
		default:
			cache.Unlock()
			select {
			case <-previous.done:
				return previous.version, previous.err
			case <-ctx.Done():
				return "", ctx.Err()
			}
		}
	}
	probe := &agentVersionProbe{done: make(chan struct{})}
	cache.entries[key] = probe
	cache.Unlock()
	go func() {
		defer close(probe.done)
		checkCtx, cancel := context.WithTimeout(context.Background(), bound)
		defer cancel()
		cmd := exec.CommandContext(checkCtx, absolute, "--version")
		if filepath.Base(absolute) == "agy" || filepath.Base(resolved) == "agy" {
			cmd.Env = antigravityCLIEnvironment(os.Environ())
		}
		cmd.Dir = os.TempDir()
		cmd.WaitDelay = 2 * time.Second
		output, err := cmd.CombinedOutput()
		probe.version, probe.err, probe.at = parse(string(output)), err, time.Now()
		cache.Lock()
		defer cache.Unlock()
		if len(cache.entries) > 128 {
			for k, old := range cache.entries {
				if old == probe {
					continue
				}
				select {
				case <-old.done:
					delete(cache.entries, k)
				default:
				}
				if len(cache.entries) <= 96 {
					break
				}
			}
		}
	}()
	select {
	case <-probe.done:
		return probe.version, probe.err
	case <-ctx.Done():
		return "", ctx.Err()
	}
}

// Only a version line identifies the executable. A warning mentioning another
// release must not be accepted as confirmation of the installed command.
func codexReportedVersion(output string) string {
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && (fields[0] == "codex-cli" || fields[0] == "codex") {
			version := strings.TrimPrefix(fields[1], "v")
			if version != "" && agentSemver.FindString(version) == version {
				return version
			}
		}
	}
	// Also accept a version-only response, but never a number embedded in a
	// warning or other prose.
	plain := strings.TrimPrefix(strings.TrimSpace(output), "v")
	if plain != "" && agentSemver.FindString(plain) == plain {
		return plain
	}
	return ""
}

// Confirmation follows mutation, so it must execute the selected command
// afresh rather than accepting a cache entry for an unchanged launcher file.
func confirmCodexInstallation(ctx context.Context, path, expected string) error {
	check, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	command := exec.CommandContext(check, path, "--version")
	command.Dir = os.TempDir()
	command.WaitDelay = 2 * time.Second
	output, err := command.CombinedOutput()
	if err != nil {
		if check.Err() != nil {
			return fmt.Errorf("selected Codex command did not confirm its version within 90 seconds")
		}
		return fmt.Errorf("selected Codex command could not report its version")
	}
	actual := codexReportedVersion(string(output))
	if codexReleaseVersion(actual) != codexReleaseVersion(expected) {
		return fmt.Errorf("selected Codex command reported %q instead of %s", actual, expected)
	}
	return nil
}

func invalidateAgentVersion(path string) {
	if path == "" {
		return
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return
	}
	agentVersionProbes.Lock()
	defer agentVersionProbes.Unlock()
	for key := range agentVersionProbes.entries {
		if strings.HasPrefix(key, absolute+":") {
			delete(agentVersionProbes.entries, key)
		}
	}
}
