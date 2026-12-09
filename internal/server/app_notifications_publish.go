package server

import (
	"net/http"
	"strings"
	"unicode"
)

type notificationOrigin struct {
	ChatID      string `json:"chatId"`
	ChatTitle   string `json:"chatTitle"`
	Harness     string `json:"harness"`
	ProjectID   string `json:"projectId,omitempty"`
	ProjectName string `json:"projectName,omitempty"`
	Machine     string `json:"machine"`
}
type notificationPublishRequest struct {
	ClientRef string `json:"clientRef"`
	Title     string `json:"title"`
	Detail    string `json:"detail"`
	Severity  string `json:"severity"`
	WorkID    string `json:"workId"`
	ChatID    string `json:"chatId"`
}

func validNotificationText(value string, limit int, required bool) bool {
	return len(value) <= limit && (!required || strings.TrimSpace(value) != "") && !strings.ContainsFunc(value, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' })
}

// A notification stays on its caller's server. Connected browser clients poll
// that journal with the existing machine-qualified cursor and action routing.
func (s *Server) handleSendNotification(w http.ResponseWriter, r *http.Request) {
	http.Error(w, "Global notifications are reserved for server-derived Work lifecycle and attention events", http.StatusForbidden)
	return
}
