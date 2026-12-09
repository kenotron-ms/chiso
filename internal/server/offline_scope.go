package server

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"os"
)

// Offline snapshots are private to this OS account, machine and state root.
// This is a non-secret namespace, never an authentication credential.
func (s *Server) handleOfflineScope(w http.ResponseWriter, r *http.Request) {
	host, err := os.Hostname()
	if err != nil {
		http.Error(w, "Offline identity unavailable", http.StatusServiceUnavailable)
		return
	}
	scope := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%d\x00%s", host, os.Getuid(), s.sdkChats.dir)))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	_, _ = fmt.Fprintf(w, `{"scope":"%x"}`, scope)
}
