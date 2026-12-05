package identity

import (
	"os"
	"strings"
)

// LookupEnv gives an explicitly set CHISO_* variable precedence, including an
// empty value, then falls back to its legacy MUXTERM_* spelling. Other names
// retain the standard library semantics.
func LookupEnv(name string) (string, bool) {
	if strings.HasPrefix(name, "MUXTERM_") {
		if value, ok := os.LookupEnv("CHISO_" + strings.TrimPrefix(name, "MUXTERM_")); ok {
			return value, true
		}
	}
	return os.LookupEnv(name)
}

func Getenv(name string) string { value, _ := LookupEnv(name); return value }
