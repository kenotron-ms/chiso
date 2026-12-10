package mcp

import (
	"encoding/json"
	"fmt"
	"net/http"
)

func registerNotificationTools(srv *Server) {
	pt := newPublishTools()
	str := map[string]any{"type": "string"}
	srv.Register("send_notification", "Global notifications are currently reserved for server-derived Work lifecycle and attention events. Generic agent publication is disabled, including messages carrying a work_id. Use update_work_item to record real Work progress and attention; chat and watch delivery remain available.", map[string]any{"type": "object", "additionalProperties": false, "properties": withMachine(map[string]any{"client_ref": map[string]any{"type": "string", "minLength": 1, "maxLength": 256}, "title": map[string]any{"type": "string", "minLength": 1, "maxLength": 160}, "detail": map[string]any{"type": "string", "maxLength": 4096}, "severity": map[string]any{"type": "string", "enum": []string{"info", "success", "warning", "error"}}, "work_id": str, "chat_id": str}), "required": []string{"client_ref", "title", "severity"}}, func(args map[string]any) (string, error) {
		for key := range args {
			switch key {
			case "client_ref", "title", "detail", "severity", "work_id", "chat_id", "machine":
			default:
				return "", fmt.Errorf("unknown notification argument %q", key)
			}
		}
		if err := refuseRemote(args, "notifications must be published on the originating chat machine; call from a chat on that machine"); err != nil {
			return "", err
		}
		body := map[string]any{}
		for _, key := range []struct{ arg, json string }{{"client_ref", "clientRef"}, {"title", "title"}, {"detail", "detail"}, {"severity", "severity"}, {"work_id", "workId"}, {"chat_id", "chatId"}} {
			if v, ok, err := argStringOptional(args, key.arg); err != nil {
				return "", err
			} else if ok {
				body[key.json] = v
			}
		}
		data, _ := json.Marshal(body)
		result, err := pt.doRequest(http.MethodPost, "/api/notifications", data)
		return string(result), err
	})
}
