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
		inputs["goal_condition"] = item.GoalCondition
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
			Inputs map[string]any `json:"inputs"`
		}
		if json.Unmarshal(data.Prepared, &prepared) != nil || prepared.Inputs["goal_condition"] != item.GoalCondition {
			return nil, "", fmt.Errorf("preflight belongs to a different Work goal revision")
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
