package server

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"

	"github.com/kenotron-ms/chiso/internal/resolvetool"
)

// These are deterministic canonical client calls to the hosted API. The chat
// already owns the Work goal; delegating it does not require a second local AI.
func resolveAPICapability(capability string) bool {
	return slices.Contains([]string{"preflight", "upload", "submit", "diagnostics", "workspace-tree", "download", "download-data", "download-workspace", "restore-bundle"}, capability)
}

// Work's condition remains the coordinator's complete acceptance contract.
// The hosted worker cannot call Chiso or write into the caller's filesystem.
// Keep the original verbatim, and make that execution boundary part of the
// submitted condition rather than asking the worker to discover it by failing.
func resolveHostedCondition(condition string, source sdkWorkResolveSource) string {
	return fmt.Sprintf(`## Hosted outcome
Complete the repository work and hosted verification required by the filed Work condition below, returning the required useful files and evidence, OR report the exact blocker and preserve useful partial results. Evaluate this hosted Goal against the hosted duties described here. Hosted success does not complete Chiso Work.

## Execution boundary
The local Chiso coordinator owns the complete filed condition, unchanged. You own its repository/source work, deliverable contents, and checks executable in the hosted environment. Preserve every requested deliverable, constraint and permitted effect. Do not replace the task with a marker, explanation or plan. If a required hosted duty cannot be completed, report it as incomplete with evidence; do not silently omit it.

Chiso API calls, local Work bookkeeping, inspection/recovery of the caller's private invocation receipts, canonical transport/retrieval, writing returned files to caller-local destinations, and independent caller acceptance are coordinator duties. Return files for the coordinator to deliver to any caller-local paths named below; do not try to access that caller filesystem or its Chiso session. Report hosted checks separately from these outstanding caller duties. Other requested verification and delivery requirements remain in scope; this boundary grants no new permission and does not turn an unavailable hosted requirement into success.

## Source
Repository: %s
Immutable revision: %s
Base ref: %s
Use this exact source/base, preserving its provenance in the returned evidence. Repository access and publication permissions come only from the selected submission scope.

## Filed Work condition (verbatim; end-to-end coordinator contract)
%s`, source.Repository, source.Revision, source.BaseRef, condition)
}

func prepareResolveAPIRequest(item *sdkWorkItem, run *sdkWorkResolveRun, tool *sdkWorkResolveTool, capability, callID string, source sdkWorkResolveSource, args map[string]any) ([]string, string, error) {
	root := run.StateDirectory
	service := ""
	if capability == "preflight" || capability == "upload" {
		if strings.TrimSpace(source.Repository) == "" || len(source.Repository) > 2048 || !resolveSourceRevision.MatchString(source.Revision) {
			return nil, "", fmt.Errorf("explicit source repository and immutable 40-character revision required")
		}
		if tool.Source.Repository != "" && tool.Source != source {
			return nil, "", fmt.Errorf("the original source repository and revision are frozen")
		}
		tool.Source = source
		service = item.Execution.Service
		args["service"] = service
	}
	switch capability {
	case "preflight":
		if len(tool.Reference) > 0 || !slices.Contains([]string{"not_submitted", "preparing", "failed"}, run.Phase) {
			return nil, "", fmt.Errorf("submission already reserved; inspect its original receipt")
		}
		inputs, ok := args["inputs"].(map[string]any)
		if !ok {
			return nil, "", fmt.Errorf("hosted Goal inputs required")
		}
		if pipeline, supplied := inputs["pipeline"]; supplied && pipeline != "goal" {
			return nil, "", fmt.Errorf("Work delegates the hosted Goal pipeline")
		}
		if condition, supplied := inputs["goal_condition"]; supplied && condition != item.GoalCondition {
			return nil, "", fmt.Errorf("hosted goal must match the filed Work condition")
		}
		inputs["pipeline"] = "goal"
		inputs["goal_condition"] = resolveHostedCondition(item.GoalCondition, source)
		if err := prepareResolveRepositoryAccess(inputs, args, source, run.OperationID, item.Execution.Allowed, true); err != nil {
			return nil, "", err
		}
		args["resolver"] = "dot-graph"
		args["original_intent"] = item.GoalCondition
		if item.Execution.ProjectID != "" {
			args["project_id"] = item.Execution.ProjectID
		}
		run.Phase = "preparing"
		return []string{"inputs", "capabilities", "repository_access", "repository_accesses", "worker_bundle", "service_connections"}, service, nil
	case "upload":
		if !slices.Contains(item.Execution.Allowed, "upload") || len(tool.Reference) > 0 {
			return nil, "", fmt.Errorf("source upload is unavailable for this Work scope")
		}
		args["operation_id"] = callID
		args["allowed"] = []string{"upload"}
		return []string{"path"}, service, nil
	case "submit":
		if len(tool.Reference) > 0 || !slices.Contains([]string{"preparing", "not_submitted", "failed"}, run.Phase) {
			return nil, "", fmt.Errorf("submission already reserved; inspect its original receipt")
		}
		// A proven local setup failure may be retried with the same frozen
		// request and canonical operation ID. The caller's digest and effect
		// fences below still reject changed scope or uncertain prior effects;
		// the canonical receipt prevents an accepted create from redispatching.
		preflightID := stringValue(args["preflight_call_id"])
		call, found, err := retainedResolveCall(root, preflightID, tool.Calls)
		if err != nil || !found || call.Capability != "preflight" {
			return nil, "", fmt.Errorf("select this Work's completed preflight invocation")
		}
		operation, err := resolvetool.ReadOperation(root, preflightID)
		if err != nil || operation.State != "returned" || operation.Result == nil || operation.Result.Capability != "preflight" || operation.Result.Outcome != "completed" {
			return nil, "", fmt.Errorf("preflight has not returned valid hosted inputs")
		}
		var data struct {
			Prepared json.RawMessage `json:"prepared"`
		}
		if json.Unmarshal(operation.Result.Data, &data) != nil || len(data.Prepared) == 0 || string(data.Prepared) == "null" {
			return nil, "", fmt.Errorf("retained preflight preparation unavailable")
		}
		var prepared struct {
			Inputs         map[string]any `json:"inputs"`
			Binding        map[string]any `json:"binding"`
			OriginalIntent string         `json:"original_intent"`
		}
		if json.Unmarshal(data.Prepared, &prepared) != nil || prepared.OriginalIntent != item.GoalCondition ||
			(prepared.Inputs["goal_condition"] != resolveHostedCondition(item.GoalCondition, tool.Source) && prepared.Inputs["goal_condition"] != item.GoalCondition) {
			return nil, "", fmt.Errorf("preflight belongs to a different Work goal revision")
		}
		var envelope map[string]any
		if json.Unmarshal(data.Prepared, &envelope) != nil {
			return nil, "", fmt.Errorf("retained preflight preparation unavailable")
		}
		// Check the canonical return as well as caller inputs. Older preflights
		// may predate this guard; never repair their private prepared object.
		if err := prepareResolveRepositoryAccess(prepared.Inputs, envelope, tool.Source, run.OperationID, item.Execution.Allowed, false); err != nil {
			return nil, "", err
		}
		// Validate app-owned upload references before freezing this submission.
		// An attempt ID or a foreign call must not turn a correctable local
		// argument error into an immutable, unresolvable create reservation.
		uploads, supplied := args["uploads"]
		mapping, valid := uploads.(map[string]any)
		if supplied && !valid {
			return nil, "", fmt.Errorf("select this Work's completed upload")
		}
		for field, input := range prepared.Inputs {
			if handle, ok := input.(string); ok && strings.HasPrefix(handle, "upload:") && stringValue(mapping[field]) == "" {
				return nil, "", fmt.Errorf("select this Work's completed upload")
			}
		}
		for field, value := range mapping {
			id := stringValue(value)
			uploadCall, found, err := retainedResolveCall(root, id, tool.Calls)
			if err != nil || !found || uploadCall.Capability != "upload" {
				return nil, "", fmt.Errorf("select this Work's completed upload")
			}
			upload, err := resolvetool.ReadOperation(root, id)
			if err != nil || upload.State != "returned" || upload.Result == nil || upload.Result.Capability != "upload" || upload.Result.Outcome != "completed" || upload.Result.OperationID != id {
				return nil, "", fmt.Errorf("select this Work's completed upload")
			}
			var receipt struct {
				Binding       map[string]any `json:"binding"`
				ServerReceipt struct {
					Handle string `json:"handle"`
				} `json:"server_receipt"`
			}
			if json.Unmarshal(upload.Result.Data, &receipt) != nil || receipt.ServerReceipt.Handle == "" || receipt.ServerReceipt.Handle != stringValue(prepared.Inputs[field]) {
				return nil, "", fmt.Errorf("upload does not match the prepared file")
			}
			preparedBinding, _ := json.Marshal(prepared.Binding)
			uploadBinding, _ := json.Marshal(receipt.Binding)
			if string(preparedBinding) != string(uploadBinding) {
				return nil, "", fmt.Errorf("upload belongs to another connection")
			}
		}
		// Prepared, including binding, project, inputs and guidance, comes only
		// from the private canonical result, never a caller-substituted object.
		delete(args, "preflight_call_id")
		args["prepared"] = data.Prepared
		args["operation_id"] = run.OperationID
		args["allowed"] = item.Execution.Allowed
		run.Phase = "preparing"
		return []string{"preflight_call_id", "uploads"}, "", nil
	case "workspace-tree":
		if len(tool.Reference) == 0 {
			return nil, "", fmt.Errorf("no accepted hosted reference")
		}
		args["ref"] = tool.Reference
		return []string{"snapshot", "prefix", "offset", "limit", "transfer_max_bytes", "timeout_seconds"}, "", nil
	case "diagnostics":
		if len(tool.Reference) == 0 {
			return nil, "", fmt.Errorf("no accepted hosted reference")
		}
		args["ref"] = tool.Reference
		return []string{"tail", "include_data_tree", "timeout_seconds", "transfer_max_bytes"}, "", nil
	case "download", "download-data", "download-workspace":
		if len(tool.Reference) == 0 {
			return nil, "", fmt.Errorf("no accepted hosted reference")
		}
		args["ref"] = tool.Reference
		args["destination"] = filepath.Join(root, "returns", callID)
		keys := map[string][]string{
			"download":           {"artifact", "snapshot"},
			"download-data":      {"data_path", "snapshot"},
			"download-workspace": {"workspace_path", "snapshot", "max_bytes", "timeout_seconds"},
		}
		return keys[capability], "", nil
	case "restore-bundle":
		if len(tool.Reference) == 0 {
			return nil, "", fmt.Errorf("no accepted hosted reference")
		}
		args["ref"] = tool.Reference
		args["bundle_restore"] = map[string]any{
			"bundle_snapshot": args["bundle_snapshot"], "manifest_snapshot": args["manifest_snapshot"],
			"base_repo": args["base_repo"], "expected_base": tool.Source.Revision,
			"destination": filepath.Join(root, "returns", callID),
		}
		if limits, ok := args["restoration_limits"]; ok {
			args["bundle_restore"].(map[string]any)["restoration_limits"] = limits
		}
		for _, key := range []string{"bundle_snapshot", "manifest_snapshot", "base_repo", "restoration_limits"} {
			delete(args, key)
		}
		return []string{"bundle_snapshot", "manifest_snapshot", "base_repo", "restoration_limits"}, "", nil
	}
	return nil, "", fmt.Errorf("unsupported hosted API capability")
}
