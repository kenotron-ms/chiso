package identity

import (
	"fmt"
	"net/http"
	"strings"
)

// NormalizeHeaders maps legacy request names onto canonical names exactly once
// at ingress. Conflicting or repeated authority values are rejected, and legacy
// names are removed before proxy code strips or replaces canonical authority.
func NormalizeHeaders(header http.Header) error {
	for key, values := range header {
		if !strings.HasPrefix(key, "X-Muxterm-") && !strings.HasPrefix(key, "X-Chiso-") {
			continue
		}
		if len(values) != 1 {
			return fmt.Errorf("repeated compatibility header %s", key)
		}
		if !strings.HasPrefix(key, "X-Muxterm-") {
			continue
		}
		canonical := "X-Chiso-" + strings.TrimPrefix(key, "X-Muxterm-")
		if current, ok := header[canonical]; ok && (len(current) != 1 || current[0] != values[0]) {
			return fmt.Errorf("conflicting compatibility header %s", canonical)
		}
		header[canonical] = values
	}
	for key := range header {
		if strings.HasPrefix(key, "X-Muxterm-") {
			delete(header, key)
		}
	}
	return nil
}

// ExpandHeaders emits both spellings after the sender has established its
// authority. Canonical values win; ingress normalization rejects disagreement.
// This also lets a proxy relay legacy response metadata to a canonical client.
func ExpandHeaders(header http.Header) {
	for key, values := range header {
		if strings.HasPrefix(key, "X-Muxterm-") {
			canonical := "X-Chiso-" + strings.TrimPrefix(key, "X-Muxterm-")
			if _, ok := header[canonical]; !ok {
				header[canonical] = append([]string(nil), values...)
			}
		}
	}
	for key, values := range header {
		if strings.HasPrefix(key, "X-Chiso-") {
			header["X-Muxterm-"+strings.TrimPrefix(key, "X-Chiso-")] = append([]string(nil), values...)
		}
	}
}
