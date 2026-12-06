package config

import (
	"os"
	"path/filepath"

	"github.com/kenotron-ms/chiso/internal/identity"
)

// DefaultPath returns the default path to the chiso config file.
// It follows the XDG Base Directory specification:
//   - If XDG_CONFIG_HOME is set, uses $XDG_CONFIG_HOME/chiso/config.toml
//   - Otherwise falls back to $HOME/.config/chiso/config.toml
func DefaultPath() string {
	base := os.Getenv("XDG_CONFIG_HOME")
	if base == "" {
		base = filepath.Join(os.Getenv("HOME"), ".config")
	}
	return filepath.Join(identity.Directory(base), "config.toml")
}
