package mcp

import "net/http"

func registerJobWatchTools(srv *Server) {
	pt := newPublishTools()
	srv.Register("create_command_watch", "Create a deterministic command watch on the selected machine using its server OS user, target chat project directory and existing CLI credentials. Only create for an explicitly authorized read-only executable/argument vector; never put secrets in arguments. No implicit shell, no LLM polling, no agent turn on delivery. Optional owned artifact {name,version,source,sha256} stores reviewed generated detector code (max16KiB), computes/verifies its hash and substitutes exactly one literal {{artifact}} argv item. Optional observer.outputContract=detector.v1 exchanges stdin {version:1,checkpoint} and stdout {version:1,observation,checkpoint}; checkpoint <=4KiB persists only with good observations; paths address observation. Optional definition.delivery=signals|signals-and-alert opts into standard detector facts; default alert preserves informational behavior. Signal delivery requires an owned artifact and observation.signals array (0–16 candidates, each {id,type,subject,data}, at most8KiB); id is a stable occurrence key, type a literal dotted fact type, data non-null JSON. Host assigns source/time/event/run/project provenance and commits events with checkpoint. Ordinary checks never invoke an agent. Configure an explicit create_job/update_job signal_trigger for any reaction; no subscription means zero agent turns. Read facts with list_detector_signals. For a requested follow-up, create the detector enabled=false, create the explicit subscribed Job, then enable the detector; otherwise a from-now subscription can miss an already-emitted setup fact. Use replay only when explicitly selected. Definition version=1: observer {executable,args,timeoutSeconds:1–40,maxOutputBytes:64–262144}; projection {format:json|text,paths:[RFC6901 pointers],sortArrays,identityPath}; mode=change|match; predicate {op:equals|in|exists|contains,path,value,values}; continuous; ignoreInitialMatch; intervalSeconds:30–3600. Change establishes its first baseline quietly; match alerts on first true unless ignoreInitialMatch. Continuous match re-arms after false or a different identity. Errors are unknown and preserve baseline. Use list_jobs/get_job, update_job, run_job and archive_job for lifecycle. Reuse client_ref on uncertain acknowledgement.",
		map[string]any{"type": "object", "properties": withMachine(map[string]any{
			"client_ref": map[string]any{"type": "string"}, "chat_id": map[string]any{"type": "string"}, "name": map[string]any{"type": "string"}, "enabled": map[string]any{"type": "boolean"},
			"definition": map[string]any{"type": "object", "description": "Versioned command, projection, predicate and polling definition; see tool description. Additional fields are rejected by the API."},
		}), "required": []string{"client_ref", "chat_id", "definition"}}, func(args map[string]any) (string, error) {
			ref, err := jobClientRef(args)
			if err != nil {
				return "", err
			}
			chat, err := argString(args, "chat_id")
			if err != nil {
				return "", err
			}
			body := map[string]any{"clientRef": ref, "chatId": chat, "definition": args["definition"]}
			for _, k := range []string{"name", "enabled"} {
				if v, ok := args[k]; ok {
					body[k] = v
				}
			}
			return jobToolRequest(pt, args, http.MethodPost, "/api/sdk-command-watches", body, "job")
		})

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
