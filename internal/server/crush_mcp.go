package server

import (
	"os"
	"path/filepath"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

// prepareCrushMCP uses the same per-chat origin capability as the other
// harnesses. Only explicitly enabled connections are mounted.
func (h *sdkChatHost) prepareCrushMCP(args map[string]any) error {
	id, _ := args["sessionId"].(string)
	token, _ := args["originToken"].(string)
	if len(id) != 32 || len(token) != 64 {
		return runtimeAdmissionRefused("Chat identity unavailable")
	}
	origin := filepath.Join(h.dir, "origin", id+"-crush.token")
	if err := os.MkdirAll(filepath.Dir(origin), 0700); err != nil {
		return err
	}
	if err := atomicfile.Write(origin, []byte(token), 0600); err != nil {
		return err
	}
	binary, err := os.Executable()
	if err != nil {
		return err
	}
	env := map[string]string{"CHISO_CHAT_ORIGIN_FILE": origin, "MUXTERM_CHAT_ORIGIN_FILE": origin, "CHISO_MCP_GUIDANCE": "conversation"}
	for _, name := range []string{"CONFIG_HOME", "DATA_HOME", "CACHE_HOME", "RUNTIME_DIR"} {
		env["CHISO_INSTANCE_XDG_"+name] = os.Getenv("XDG_" + name)
		env["MUXTERM_INSTANCE_XDG_"+name] = os.Getenv("XDG_" + name)
	}
	servers := map[string]any{"chiso": map[string]any{"type": "stdio", "command": binary, "args": []string{"mcp"}, "env": env}}
	for _, connection := range []struct{ marker, name, command string }{
		{"github-enabled", "github", "github"}, {"remote.json", "remote", "remote"}, {"microsoft-graph/personal/enabled", "microsoft_personal", "microsoft-personal"},
	} {
		if _, err := os.Stat(filepath.Join(h.dir, "connections", connection.marker)); err == nil {
			servers[connection.name] = map[string]any{"type": "stdio", "command": binary, "args": []string{"connection-mcp", connection.command}, "env": env}
		}
	}
	args["nativeMCP"] = servers
	return nil
}
