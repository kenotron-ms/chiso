package mcp

import (
	"fmt"
	"net/http"
	"os"
	"strings"

	"github.com/kenotron-ms/chiso/internal/identity"
)

func setChatCaller(request *http.Request) error {
	defer identity.ExpandHeaders(request.Header)
	request.Header.Set("X-Chiso-Agent", "1")
	if token := identity.Getenv("MUXTERM_CHAT_ORIGIN_TOKEN"); token != "" {
		request.Header.Set("X-Chiso-Origin", token)
	}
	if path := identity.Getenv("MUXTERM_CHAT_ORIGIN_FILE"); path != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("read caller capability: %w", err)
		}
		if strings.TrimSpace(string(data)) == "" {
			return fmt.Errorf("empty caller capability")
		}
		request.Header.Set("X-Chiso-Origin", strings.TrimSpace(string(data)))
	}
	return nil
}

func scopedChatTool(name string) bool {
	switch name {
	// Terminal interaction is an explicit capability. Keep the existing handlers
	// and their workspace/pane validation and machine routing for chat callers.
	case "get_screen", "send_input", "run_command", "send_chat_message", "spawn_chat", "get_chat_goal", "control_chat_goal", "report_goal_evidence":
		return true
	case "session_send", "close_pane", "close_workspace", "spawn_lane", "move_chat", "append_page_markdown", "delete_chat_page", "add_page_visualization", "create_trigger", "set_trigger_enabled", "delete_trigger":
		return false
	}
	return true
}
