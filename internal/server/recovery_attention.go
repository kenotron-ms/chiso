package server

import "strings"

// Retry exhaustion is diagnostic evidence, never evidence that a person can
// repair a transport. Explicit credential/permission gates take precedence.
func recoveryNeedsAccess(message string) bool {
	text := strings.ToLower(strings.TrimSpace(message))
	for _, gate := range []string{"authentication failed", "authentication expired", "unauthorized", "permission denied", "access denied", "invalid api key", "sign in required", "login required", "http 401"} {
		if strings.Contains(text, gate) {
			return true
		}
	}
	return strings.Contains(text, "http 403") && !strings.Contains(text, "rate limit")
}

func automaticRecoveryFailure(message string) bool {
	if recoveryNeedsAccess(message) {
		return false
	}
	text := strings.ToLower(strings.TrimSpace(message))
	if text == "eof" || strings.HasSuffix(text, ": eof") {
		return true
	}
	for _, transient := range []string{"rate limit", "sdk sidecar unavailable", "sdk sidecar unix socket unavailable", "chat runtime changed during the request", "context deadline exceeded", "timeout", "timed out", "connection refused", "connection reset", "connection closed", "network is unreachable", "no route to host", "temporary failure", "econnreset", "econnrefused", "fetch failed", "socket hang up", "unexpected eof", "http 408", "http 429", "http 500", "http 502", "http 503", "http 504"} {
		if strings.Contains(text, transient) {
			return true
		}
	}
	return false
}
