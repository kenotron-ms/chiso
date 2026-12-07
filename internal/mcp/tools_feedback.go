package mcp

import (
	"encoding/json"
	"net/http"
)

func registerFeedbackTools(srv *Server) {
	str := map[string]any{"type": "string"}
	list := map[string]any{"type": "array", "items": str}
	props := map[string]any{
		"client_ref": map[string]any{"type": "string", "description": "Stable request identity. Retry with exactly the same fields; uncertain creation is reconciled, never replayed."},
		"kind":       map[string]any{"type": "string", "enum": []string{"bug", "feature"}},
		"title":      str, "summary": str, "impact": str, "observed": str, "expected": str,
		"reproduction": list, "environment": str, "acceptance_checks": list, "design_suggestions": str,
		"links": list, "attachments": list,
		"owner": map[string]any{"type": "string", "description": "Defaults to kenotron-ms. Override for an explicitly chosen destination or disposable fixture."},
		"repo":  map[string]any{"type": "string", "description": "Defaults to chiso."},
	}
	schema := map[string]any{"type": "object", "properties": withMachine(props), "required": []string{"client_ref", "kind", "title", "summary", "acceptance_checks"}, "additionalProperties": false}
	fn := func(args map[string]any) (string, error) {
		if err := refuseRemote(args, "File feedback from the machine holding the GitHub Connections credentials"); err != nil {
			return "", err
		}
		body, err := json.Marshal(args)
		if err != nil {
			return "", err
		}
		result, err := newPublishTools().chatRequest(args, http.MethodPost, "/api/feedback/github", body)
		return workToolResult(args, result, err)
	}
	description := "File explicitly requested Chiso bug feedback or a feature request as a polished GitHub issue, using existing Connections credentials. Defaults to kenotron-ms/chiso; always applies chiso:work. Explicit filing needs no additional confirmation. Preserve the user's intent and supply meaningful observable acceptance_checks. Never invent reproduction or environment: omitted details are marked unknown. Only include relevant, user-authorized details, never a private transcript or credentials. links and attachments accept already published HTTPS URLs; use existing publish_file/publication paths for user-provided files and disclose public visibility/expiry as applicable. Returns publication status, issue number, URL, title and labels. Reuse client_ref and identical input after timeout; uncertain outcomes are reconciled without another create."
	srv.Register("file_feedback", description, schema, fn)
	srv.Register("chiso_feedback", "Chiso alias for file_feedback. "+description, schema, fn)
	srv.Register("muxterm_feedback", "Compatibility alias for file_feedback. "+description, schema, fn)
}
