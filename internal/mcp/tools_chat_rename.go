package mcp

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"
)

func registerChatRenameTool(srv *Server, pt *publishTools) {
	srv.Register("rename_chat", "Rename a chat and persist its manually chosen title. Use session_id=self to rename the calling chat. Set machine for a connected remote host.",
		map[string]any{"type": "object", "properties": withMachine(map[string]any{
			"session_id": map[string]any{"type": "string"},
			"title":      map[string]any{"type": "string", "minLength": 1, "maxLength": 80},
		}), "required": []string{"session_id", "title"}, "additionalProperties": false},
		func(args map[string]any) (string, error) {
			id, err := argString(args, "session_id")
			if err != nil || id == "" || strings.ContainsAny(id, "/\\") || id == "." || id == ".." {
				return "", fmt.Errorf("choose a chat ID")
			}
			title, err := argString(args, "title")
			if err != nil || strings.TrimSpace(title) == "" || utf8.RuneCountInString(title) > 80 {
				return "", fmt.Errorf("title must be 1-80 characters")
			}
			data, err := pt.chatRequest(args, http.MethodPost, "/api/sdk-chats/"+url.PathEscape(id)+"/rename", []byte(jsonText(map[string]string{"title": title})))
			return string(data), err
		})
}
