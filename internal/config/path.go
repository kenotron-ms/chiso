package config

import (
	"os"
	"path/filepath"

	"github.com/kenotron-ms/chiso/internal/identity"
)

// DefaultPath discovers the Chiso config file under XDG_CONFIG_HOME or ~/.config.
func DefaultPath() string {
	base := os.Getenv("XDG_CONFIG_HOME")
	if base == "" {
		base = filepath.Join(os.Getenv("HOME"), ".config")
	}
	return filepath.Join(identity.Directory(base), "config.toml")
}
