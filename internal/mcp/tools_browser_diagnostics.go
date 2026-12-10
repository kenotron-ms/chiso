package mcp

import (
	"encoding/json"
	"net/http"
)

func registerBrowserDiagnosticTools(srv *Server) {
	pt := newPublishTools()
	srv.Register("browser_diagnostics", "On explicit human request, inspect recent sanitized diagnostics from one connected browser window on this server/account. First list windows, then select its exact window_id. inspect/export returns actual browser-local records with source/time; unavailable is distinct from empty. clear deletes that local ring. No automatic upload or server log substitute. Never retrieve speculatively.", map[string]any{"type": "object", "additionalProperties": false, "properties": withMachine(map[string]any{
		"action":    map[string]any{"type": "string", "enum": []string{"windows", "inspect", "export", "clear"}},
		"window_id": map[string]any{"type": "string"}, "component": map[string]any{"type": "string", "maxLength": 96}, "after": map[string]any{"type": "string", "maxLength": 64}, "limit": map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
	}), "required": []string{"action"}}, func(args map[string]any) (string, error) {
		if err := refuseRemote(args, "browser diagnostics belong to the authenticated local server/account; call on the selected server"); err != nil {
			return "", err
		}
		action, _ := args["action"].(string)
		if action == "windows" {
			result, err := pt.doRequest(http.MethodGet, "/api/browser-diagnostics", nil)
			return string(result), err
		}
		body := map[string]any{"action": action}
		for _, pair := range [][2]string{{"window_id", "windowId"}, {"component", "component"}, {"after", "after"}, {"limit", "limit"}} {
			if value, ok := args[pair[0]]; ok {
				body[pair[1]] = value
			}
		}
		data, _ := json.Marshal(body)
		result, err := pt.doRequest(http.MethodPost, "/api/browser-diagnostics", data)
		return string(result), err
	})
}
