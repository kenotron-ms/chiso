package main

import (
	"os"
	"strings"
)

// Preserve installed launchers while canonical variables take precedence.
func desktopEnv(name string) string {
	canonical := strings.Replace(name, "MUXTERM_", "CHISO_", 1)
	if value, ok := os.LookupEnv(canonical); ok {
		return value
	}
	return os.Getenv(name)
}
