package mcp

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

func registerChatBranchTools(srv *Server, pt *publishTools) {
	for _, op := range []struct{ name, mode, description string }{
		{"retry_chat_message", "retry", "Retry one accepted user message or steer with its original text and attachments in a new chat."},
		{"edit_chat_message", "edit", "Send a revised user message or steer in a new chat. Supply replacement content. Original attachments are retained."},
		{"fork_chat", "fork", "Fork at the current transcript tip, or through a turn.completed event_id, without sending anything. With input_id, instead replay that user message or steer in the fork. Choose harness to fork across agents."},
	} {
		props := map[string]any{
			"session_id": map[string]any{"type": "string", "description": "Source chat ID"},
			"client_ref": map[string]any{"type": "string", "description": "Unique action ID. Reuse for an identical retry, including after an uncertain response."},
			"input_id":   map[string]any{"type": "string", "description": "inputId of an input.accepted event from get_chat_transcript"},
			"harness":    map[string]any{"type": "string", "enum": []string{"codex", "claude", "copilot", "antigravity", "opencode", "amplifier-unified", "pi", "deepseek", "crush"}},
			"provider":   map[string]any{"type": "string"}, "model": map[string]any{"type": "string"}, "effort": map[string]any{"type": "string"},
		}
		required := []string{"session_id", "client_ref"}
		if op.mode == "fork" {
			props["event_id"] = map[string]any{"type": "string", "description": "Optional turn.completed event id, mutually exclusive with input_id"}
		} else {
			required = append(required, "input_id")
		}
		if op.mode == "edit" {
			props["content"] = map[string]any{"type": "string"}
			required = append(required, "content")
		}
		srv.Register(op.name, op.description+" The original continues independently. Prior messages are context only. Work and goals stay with the original. Only retry on explicit user intent because actions may repeat. The returned id identifies the new chat. Check forkStatus: ready means no send was requested, accepted means submitted, not-sent means setup failed, and uncertain or dispatching means never resend. Reconcile with the identical call. Use send_chat_message to continue a ready fork.", map[string]any{"type": "object", "properties": withMachine(props), "required": required, "additionalProperties": false}, func(args map[string]any) (string, error) {
			for _, key := range required {
				if v, err := argString(args, key); err != nil || strings.TrimSpace(v) == "" {
					return "", fmt.Errorf("%s is required", key)
				}
			}
			id, _ := argString(args, "session_id")
			if strings.ContainsAny(id, "/\\") || id == "." || id == ".." {
				return "", fmt.Errorf("invalid source chat ID")
			}
			body := map[string]string{"mode": op.mode}
			for k, v := range args {
				if k == "session_id" || k == "machine" {
					continue
				}
				if _, ok := props[k]; !ok {
					return "", fmt.Errorf("unknown argument %s", k)
				}
				value, ok := v.(string)
				if !ok || strings.TrimSpace(value) == "" {
					return "", fmt.Errorf("expected nonempty %s", k)
				}
				field := map[string]string{"client_ref": "clientRef", "input_id": "inputId", "event_id": "eventId"}[k]
				if field == "" {
					field = k
				}
				body[field] = value
			}
			data, err := pt.chatRequest(args, http.MethodPost, "/api/sdk-chats/"+url.PathEscape(id)+"/branch", []byte(jsonText(body)))
			return string(data), err
		})
	}
}
