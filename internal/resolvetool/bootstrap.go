package resolvetool

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Pin the deterministic API client, without the optional local Agent/model extra.
const clientRevision = "596cf4719ead41b6b3492ecae82539a5ddd15f5e"

var installMu sync.Mutex

func managedEnvironment() (string, error) {
	root, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(root, "chiso", "resolve-client", clientRevision), nil
}
func managedPython() string {
	root, err := managedEnvironment()
	if err != nil {
		return ""
	}
	return filepath.Join(root, "bin", "python")
}
func clientFailure(capability, code, message string) Result {
	issues, _ := json.Marshal([]map[string]string{{"code": code, "message": message}})
	return Result{Capability: capability, Outcome: "failed", Data: json.RawMessage(`{}`), Issues: issues}
}
func (c Client) python() string {
	if c.Python != "" {
		return c.Python
	}
	if path := managedPython(); path != "" {
		if _, err := os.Stat(filepath.Join(filepath.Dir(filepath.Dir(path)), ".ready")); err == nil {
			return path
		}
	}
	return "python3"
}

// Installation has a durable Chiso operation handle. Never run a shell, alter a
// user's environment or install the optional preparation/model dependencies.
func (c Client) bootstrap(ctx context.Context) (Result, error) {
	installMu.Lock()
	defer installMu.Unlock()
	if c.Python != "" {
		return clientFailure("install-client", "managed_client_override", "Client environment is managed by the operator"), nil
	}
	if runtime.GOOS == "windows" {
		return clientFailure("install-client", "platform_unsupported", "Resolve requires Linux or macOS"), nil
	}
	uv, err := exec.LookPath("uv")
	if err != nil {
		return clientFailure("install-client", "installer_missing", "Client installer unavailable"), nil
	}
	root, err := managedEnvironment()
	if err != nil {
		return Result{}, err
	}
	if err = os.MkdirAll(filepath.Dir(root), 0700); err != nil {
		return Result{}, err
	}
	// A process lock releases on interruption; retained setup receipts remain.
	lock, err := os.OpenFile(root+".lock", os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return Result{}, err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return clientFailure("install-client", "installation_busy", "Client installation already running"), nil
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	if _, readyErr := os.Stat(filepath.Join(root, ".ready")); readyErr == nil {
		result, invokeErr := (Client{Python: managedPython()}).Invoke(ctx, Request{Capability: "readiness"})
		if invokeErr == nil && result.Outcome == "completed" {
			result.Capability = "install-client"
			return result, nil
		}
		return clientFailure("install-client", "client_damaged", "Resolve client needs operator repair"), nil
	}
	// Only incomplete app-owned dependency files are replaceable. Work receipts
	// live in a separate private tree and never enter this cleanup path.
	if err := os.RemoveAll(root); err != nil {
		return Result{}, err
	}
	run := func(args ...string) error {
		cmd := exec.CommandContext(ctx, uv, args...)
		var diagnostic cappedBuffer
		cmd.Stderr = &diagnostic
		cmd.Env = append(os.Environ(), "UV_PYTHON_INSTALL_DIR="+filepath.Join(filepath.Dir(root), "python"), "GH_PROMPT_DISABLED=1")
		if c.GitHubConfigDirectory != "" {
			cmd.Env = append(cmd.Env, "GH_CONFIG_DIR="+c.GitHubConfigDirectory)
		}
		// Retain the install lock even if the observing app exits first.
		cmd.ExtraFiles = []*os.File{lock}
		cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		cmd.Cancel = func() error {
			if cmd.Process == nil {
				return nil
			}
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		}
		cmd.WaitDelay = 2 * time.Second
		if err := cmd.Run(); err != nil {
			reason := "failed"
			lower := strings.ToLower(string(diagnostic.Bytes()))
			for _, known := range []string{"could not read username", "authentication failed", "permission denied", "no space left", "failed to fetch", "failed to download", "no interpreter found", "failed to build", "failed to acquire lock", "no solution found", "file exists", "certificate"} {
				if strings.Contains(lower, known) {
					reason = known
					break
				}
			}
			return fmt.Errorf("Client %s: %s", args[0], reason)
		}
		return nil
	}
	if _, err = os.Stat(filepath.Join(root, "pyvenv.cfg")); os.IsNotExist(err) {
		if err = run("venv", "--python", "3.13", "--managed-python", root); err != nil {
			result := clientFailure("install-client", "installation_failed", "Could not install Resolve client")
			result.Data, _ = json.Marshal(map[string]string{"diagnostic": err.Error()})
			return result, nil
		}
	}
	if err = run("pip", "install", "--link-mode", "copy", "--python", managedPython(), "amplifier-smart-tool-resolve @ git+https://github.com/microsoft/amplifier-smart-tool-resolve@"+clientRevision); err != nil {
		result := clientFailure("install-client", "installation_failed", "Could not install Resolve client")
		result.Data, _ = json.Marshal(map[string]string{"diagnostic": err.Error()})
		return result, nil
	}
	result, err := (Client{Python: managedPython()}).Invoke(ctx, Request{Capability: "readiness"})
	if err == nil && result.Outcome == "completed" {
		if writeErr := os.WriteFile(filepath.Join(root, ".ready"), []byte(clientRevision), 0600); writeErr != nil {
			return Result{}, writeErr
		}
	}
	result.Capability = "install-client"
	return result, err
}
