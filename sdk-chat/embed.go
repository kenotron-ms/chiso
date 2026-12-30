package sdkchat

import (
	"context"
	"crypto/sha256"
	"embed"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/kenotron-ms/chiso/internal/agentproc"
	"github.com/kenotron-ms/chiso/internal/identity"
)

// The installed binary carries the sidecar and the exact npm dependency lock.
// Node packages are installed into a versioned cache before the sidecar starts.
//
//go:embed sidecar.mjs codex-memory.mjs memory-output.mjs harness-memory.mjs codex-stream.mjs acp-stream.mjs copilot-stream.mjs pi-stream.mjs deepseek-stream.mjs deepseek-resume.mjs unified-stream.mjs unified-mcp.mjs unified-policy.json unified-loopback.mjs native-common.mjs inbox-reminder.mjs antigravity-login.mjs agent-command.mjs instance-xdg.mjs user-mcp.mjs user-mcp-bridge.mjs goal-receipt.mjs claude-goal.mjs package.json package-lock.json
var files embed.FS

var names = []string{"sidecar.mjs", "codex-memory.mjs", "memory-output.mjs", "harness-memory.mjs", "codex-stream.mjs", "acp-stream.mjs", "copilot-stream.mjs", "pi-stream.mjs", "deepseek-stream.mjs", "deepseek-resume.mjs", "unified-stream.mjs", "unified-mcp.mjs", "unified-policy.json", "unified-loopback.mjs", "native-common.mjs", "inbox-reminder.mjs", "antigravity-login.mjs", "agent-command.mjs", "instance-xdg.mjs", "user-mcp.mjs", "user-mcp-bridge.mjs", "goal-receipt.mjs", "claude-goal.mjs", "package.json", "package-lock.json"}
var prepareMu sync.Mutex

func sidecarFilesReady(dir string) bool {
	for _, name := range []string{
		"sidecar.mjs",
		"codex-memory.mjs",
		"memory-output.mjs",
		"harness-memory.mjs",
		"codex-stream.mjs",
		"acp-stream.mjs",
		"copilot-stream.mjs",
		"pi-stream.mjs",
		"deepseek-stream.mjs",
		"deepseek-resume.mjs",
		"unified-stream.mjs",
		"unified-mcp.mjs", "unified-policy.json", "unified-loopback.mjs",
		"native-common.mjs",
		"inbox-reminder.mjs",
		"antigravity-login.mjs",
		"agent-command.mjs",
		"instance-xdg.mjs", "user-mcp.mjs", "user-mcp-bridge.mjs",
		"goal-receipt.mjs",
		"claude-goal.mjs",
		"node_modules/@anthropic-ai/claude-agent-sdk/package.json",
		"node_modules/@agentclientprotocol/sdk/package.json",
		"node_modules/@github/copilot-sdk/package.json",
		"node_modules/@modelcontextprotocol/sdk/package.json",
		"node_modules/undici/package.json",
		"node_modules/yaml/package.json",
		"node_modules/ws/package.json",
		"node_modules/@earendil-works/pi-coding-agent/package.json",
		"node_modules/@deepseek-ai/dsh-sdk-client/package.json",
	} {
		if info, err := os.Stat(filepath.Join(dir, name)); err != nil || !info.Mode().IsRegular() {
			return false
		}
	}
	return true
}

// DeepSeek's published runtime needs its current-platform optional native
// package. Package manifests alone also match installs made with --omit=optional.
// Probe the module at preparation, never during agent-list rendering.
func nativeDependenciesReady(dir string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "-e", "require('node-addon-require-builtin')")
	cmd.Dir = dir
	output, err := cmd.CombinedOutput()
	if err != nil {
		if len(output) > 2000 {
			output = output[:2000]
		}
		return fmt.Errorf("required native runtime component could not load: %w: %s", err, output)
	}
	return nil
}

func ready(dir string) bool {
	return sidecarFilesReady(dir) && nativeDependenciesReady(dir) == nil
}

// Prepare returns a runnable sidecar path for both source and installed builds.
// A completed cache tree is published atomically, so another process never
// starts Node against an npm install that is still in progress.
func Prepare() (string, error) {
	prepareMu.Lock()
	defer prepareMu.Unlock()
	if _, err := exec.LookPath("node"); err != nil {
		return "", fmt.Errorf("sdk-chat: Node.js is required for coding agent chats: %w", err)
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return "", fmt.Errorf("sdk-chat: resolve cache directory: %w", err)
	}
	base := filepath.Join(identity.Directory(cache), "sdk-chat")
	if err := os.MkdirAll(base, 0700); err != nil {
		return "", fmt.Errorf("sdk-chat: create cache directory: %w", err)
	}
	hash := sha256.New()
	// Installation semantics are part of cache identity. Leave older, possibly
	// active cache trees intact while publishing the corrected dependency set.
	hash.Write([]byte("sdk-chat-optional-native-v1\n"))
	contents := make(map[string][]byte, len(names))
	for _, name := range names {
		data, err := files.ReadFile(name)
		if err != nil {
			return "", fmt.Errorf("sdk-chat: read embedded %s: %w", name, err)
		}
		contents[name] = data
		hash.Write([]byte(name))
		hash.Write(data)
	}
	dest := filepath.Join(base, fmt.Sprintf("%x", hash.Sum(nil)[:8]))
	if ready(dest) {
		return filepath.Join(dest, "sidecar.mjs"), nil
	}
	npm, err := exec.LookPath("npm")
	if err != nil {
		return "", fmt.Errorf("sdk-chat: npm is required to install chat sidecar dependencies: %w", err)
	}
	lock, err := os.OpenFile(filepath.Join(base, ".install.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return "", fmt.Errorf("sdk-chat: open install lock: %w", err)
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return "", fmt.Errorf("sdk-chat: lock install: %w", err)
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN) //nolint:errcheck
	if ready(dest) {
		return filepath.Join(dest, "sidecar.mjs"), nil
	}
	tmp, err := os.MkdirTemp(base, ".install-*")
	if err != nil {
		return "", fmt.Errorf("sdk-chat: create install directory: %w", err)
	}
	defer os.RemoveAll(tmp) //nolint:errcheck
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(tmp, name), contents[name], 0600); err != nil {
			return "", fmt.Errorf("sdk-chat: extract %s: %w", name, err)
		}
	}
	installCtx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
	defer cancel()
	// npm can mistake a symlinked --prefix for a package link during validation.
	// The embedded lock pins versions and integrity, but omits public-registry
	// tarball URLs so npm obtains download locations from the user's registry.
	// Rewriting locked npmjs URLs can otherwise drop a mirror's path prefix.
	cmd := exec.CommandContext(installCtx, npm, "ci", "--include=optional", "--ignore-scripts", "--no-audit", "--no-fund")
	agentproc.Isolate(cmd)
	cmd.Dir = tmp
	output, err := cmd.CombinedOutput()
	if err != nil {
		message := string(output)
		if len(message) > 4000 {
			message = message[len(message)-4000:]
		}
		return "", fmt.Errorf("sdk-chat: failed to install chat sidecar dependencies: %w: %s", err, message)
	}
	if !sidecarFilesReady(tmp) {
		return "", fmt.Errorf("sdk-chat: npm install finished without required sidecar dependencies")
	}
	if err := nativeDependenciesReady(tmp); err != nil {
		return "", fmt.Errorf("sdk-chat: %w", err)
	}
	if err := os.RemoveAll(dest); err != nil {
		return "", fmt.Errorf("sdk-chat: remove incomplete cache: %w", err)
	}
	if err := os.Rename(tmp, dest); err != nil {
		return "", fmt.Errorf("sdk-chat: publish installed sidecar: %w", err)
	}
	return filepath.Join(dest, "sidecar.mjs"), nil
}
