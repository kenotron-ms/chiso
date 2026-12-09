package mcp

import "net/http"

func registerJobWatchTools(srv *Server) {
	pt := newPublishTools()
	srv.Register("create_pr_watch", "Watch a GitHub PR and tell a chosen chat once its current head's required checks report SUCCESS. Translate 'tell me when this PR is green' to pr_url and chat_id; condition defaults to required_checks_success. Mechanical bounded polling never invokes an agent. No alert for pending/failure/retries. Zero required checks is not green. Use list_jobs/get_job to inspect, update_job(enabled=false/true) to pause/resume, run_job to check now, and archive_job to stop. Reuse client_ref after an uncertain response; never create a live watch without a supplied target.",
		map[string]any{"type": "object", "properties": withMachine(map[string]any{
			"client_ref": map[string]any{"type": "string", "description": "Stable retry key for this creation"},
			"pr_url":     map[string]any{"type": "string", "description": "https://github.com/owner/repo/pull/number"},
			"chat_id":    map[string]any{"type": "string", "description": "Existing target chat; alert is informational and does not start or steer a turn"},
			"name":       map[string]any{"type": "string"},
			"condition":  map[string]any{"type": "string", "enum": []string{"required_checks_success"}},
			"enabled":    map[string]any{"type": "boolean"},
		}), "required": []string{"client_ref", "pr_url", "chat_id"}}, func(args map[string]any) (string, error) {
			ref, err := jobClientRef(args)
			if err != nil {
				return "", err
			}
			pr, err := argString(args, "pr_url")
			if err != nil {
				return "", err
			}
			chat, err := argString(args, "chat_id")
			if err != nil {
				return "", err
			}
			body := map[string]any{"clientRef": ref, "prUrl": pr, "chatId": chat}
			for _, key := range []string{"name", "condition"} {
				if v, present, err := argStringOptional(args, key); err != nil {
					return "", err
				} else if present {
					body[key] = v
				}
			}
			if v, present, err := argBool(args, "enabled"); err != nil {
				return "", err
			} else if present {
				body["enabled"] = v
			}
			return jobToolRequest(pt, args, http.MethodPost, "/api/sdk-job-watches", body, "job")
		})
}
