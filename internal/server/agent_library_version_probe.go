package server

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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
	return cachedAgentVersionWithin(ctx, path, 4*time.Second)
}

// Real Mac/Rosetta observations show the supported npm wrapper returning a
// version after12-18s. Keep a finite Codex bound without slowing other agents.
func cachedCodexVersion(ctx context.Context, path string) (string, error) {
	return cachedAgentVersionWithin(ctx, path, 30*time.Second)
}
func cachedAgentVersionWithin(ctx context.Context, path string, bound time.Duration) (string, error) {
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
		cmd.Dir = os.TempDir()
		output, err := cmd.CombinedOutput()
		probe.version, probe.err, probe.at = agentSemver.FindString(string(output)), err, time.Now()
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
