package server

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	"github.com/kenotron-ms/chiso/internal/identity"
)

const (
	antigravityInstallScriptURL     = "https://antigravity.google/cli/install.sh"
	antigravityLegacyManagedVersion = "1.5.15"
)

func antigravityCLIInstallSupported() bool {
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "linux/amd64", "linux/arm64", "darwin/amd64", "darwin/arm64":
		return true
	default:
		return false
	}
}

// Legacy Chiso-managed directory retained as a read-only fallback for existing
// installations that do not have agy on PATH or in ~/.local/bin.
func antigravityCLILegacyManagedDir() (string, error) {
	path, err := antigravityModePath()
	if err != nil {
		return "", err
	}
	return filepath.Join(filepath.Dir(path), "antigravity-cli", antigravityLegacyManagedVersion, runtime.GOOS+"-"+runtime.GOARCH), nil
}

func antigravityExecutableMatches(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0 && antigravityBinaryMatchesHost(path)
}

func antigravityCLIPath() string {
	if command := identity.Getenv("MUXTERM_ACP_ANTIGRAVITY_COMMAND"); command != "" {
		return command
	}
	if path, err := exec.LookPath("agy"); err == nil {
		return path
	}
	if home, err := os.UserHomeDir(); err == nil {
		local := filepath.Join(home, ".local", "bin", "agy")
		if antigravityExecutableMatches(local) {
			return local
		}
	}
	if dir, err := antigravityCLILegacyManagedDir(); err == nil {
		legacy := filepath.Join(dir, "agy")
		if antigravityExecutableMatches(legacy) {
			return legacy
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		return filepath.Join(home, ".local", "bin", "agy")
	}
	return "agy"
}

func antigravityCLIAvailable() bool {
	return antigravityCLIUsable(antigravityCLIPath())
}

func antigravityCLIUsable(command string) bool {
	path, err := exec.LookPath(command)
	return err == nil && antigravityBinaryMatchesHost(path)
}

func installAntigravityCLI(ctx context.Context) error {
	if !antigravityCLIInstallSupported() {
		return errors.New("automatic Antigravity CLI installation supports Linux and macOS on x86-64 and ARM64")
	}
	antigravityInstallMu.Lock()
	defer antigravityInstallMu.Unlock()
	return installAgentScript(ctx, antigravityInstallScriptURL)
}
