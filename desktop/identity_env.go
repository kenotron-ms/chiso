package main

import (
	"os"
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
