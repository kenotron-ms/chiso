package identity

import (
	"os"
	"strings"
)

// LookupEnv gives an explicitly set CHISO_* variable precedence, including an
// empty value, then falls back to its legacy MUXTERM_* spelling. Other names
// retain the standard library semantics.
func LookupEnv(name string) (string, bool) {
	var suffix string
	switch {
	case strings.HasPrefix(name, "MUXTERM_"):
		suffix = strings.TrimPrefix(name, "MUXTERM_")
	case strings.HasPrefix(name, "CHISO_"):
		suffix = strings.TrimPrefix(name, "CHISO_")
	default:
		return os.LookupEnv(name)
	}
	if value, ok := os.LookupEnv("CHISO_" + suffix); ok {
		return value, true
	}
	return os.LookupEnv("MUXTERM_" + suffix)
}

func Getenv(name string) string { value, _ := LookupEnv(name); return value }
