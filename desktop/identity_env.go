package main

import (
	"os"
	"path/filepath"
	"strings"
)

// Preserve installed launchers while canonical variables take precedence.
func desktopEnv(name string) string {
	canonical, legacy := name, name
	if strings.HasPrefix(name, "MUXTERM_") {
		canonical = "CHISO_" + strings.TrimPrefix(name, "MUXTERM_")
	}
	if strings.HasPrefix(name, "CHISO_") {
		legacy = "MUXTERM_" + strings.TrimPrefix(name, "CHISO_")
	}
	if value, ok := os.LookupEnv(canonical); ok {
		return value
	}
	return os.Getenv(legacy)
}

// desktopRoot is the sole legacy desktop-store discovery boundary.
func desktopRoot() string {
	base, _ := os.UserConfigDir()
	canonical := filepath.Join(base, "chiso-desktop")
	if info, err := os.Stat(canonical); err == nil && info.IsDir() {
		return canonical
	}
	old := filepath.Join(base, "muxterm-desktop")
	if info, err := os.Stat(old); err == nil && info.IsDir() {
		return old
	}
	return canonical
}
