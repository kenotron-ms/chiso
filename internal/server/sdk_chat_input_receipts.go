package server

import (
	"bufio"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// Inspect exact native input acceptance without depending on the visible history
// page. A missing ID is unknown, never permission to replay an action.
func (s *Server) handleSDKInputReceipts(w http.ResponseWriter, r *http.Request) {
	h, id := s.sdkChats, r.PathValue("id")
	h.mu.Lock()
	exists := h.chats[id] != nil
	h.mu.Unlock()
	if !exists {
		http.NotFound(w, r)
		return
	}
	ids := strings.Split(r.URL.Query().Get("ids"), ",")
	if len(ids) > 16 {
		http.Error(w, "request at most 16 input IDs", 400)
		return
	}
	wanted := make(map[string]bool, len(ids))
	for _, inputID := range ids {
		if inputID == "" || len(inputID) > 200 {
			http.Error(w, "invalid input ID", 400)
			return
		}
		wanted[inputID] = true
	}
	accepted := []string{}
	observations := []sdkEvent{}
	positions := map[string]int{}
	file, err := os.Open(filepath.Join(h.dir, id+".ndjson"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		http.Error(w, "acceptance journal unavailable", 503)
		return
	}
	if file != nil {
		defer file.Close()
		scan := bufio.NewScanner(file)
		scan.Buffer(make([]byte, 64<<10), 16<<20)
		for scan.Scan() {
			if r.Context().Err() != nil {
				return
			}
			var event sdkEvent
			if json.Unmarshal(scan.Bytes(), &event) == nil && wanted[event.InputID] &&
				(event.Type == "input.accepted" || event.Type == "input.rejected" || event.Type == "input.submitted") {
				if index, exists := positions[event.InputID]; exists {
					if observations[index].Type != "input.accepted" {
						observations[index] = event
					}
				} else {
					positions[event.InputID] = len(observations)
					observations = append(observations, event)
				}
			}
		}
		if scan.Err() != nil {
			http.Error(w, "acceptance journal unavailable", 503)
			return
		}
	}
	for _, event := range observations {
		if event.Type == "input.accepted" {
			accepted = append(accepted, event.InputID)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeSDKJSON(w, 200, map[string]any{"accepted": accepted, "events": observations})
}
