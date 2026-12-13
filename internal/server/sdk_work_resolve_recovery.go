package server

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"

	"github.com/kenotron-ms/chiso/internal/resolvetool"
)

func effectiveResolveCall(root string, call sdkWorkResolveCall) (string, error) {
	capability := call.EffectiveCapability
	if capability == "" {
		capability = call.Capability
		if capability == "recover" {
			request, err := resolvetool.ReadRequest(root, call.ID)
			if err != nil || request.StateDirectory != root {
				return "", fmt.Errorf("retained recovery scope is unavailable")
			}
			capability = request.Capability
		}
	}
	if !resolveAPICapability(capability) && !slices.Contains([]string{"submit-goal", "continue-submit-goal", "answer", "receive", "receipt", "observe", "wait", "pending"}, capability) {
		return "", fmt.Errorf("retained recovery capability is unavailable")
	}
	return capability, nil
}

// A retry of an interrupted recovery may subsume its exact request ancestry,
// never a sibling recovery or a different scope. Running ancestors still fence.
func resolveRecoveryAncestry(root, target string, calls []sdkWorkResolveCall, request resolvetool.Request) (map[string]bool, error) {
	ancestors := map[string]bool{}
	for target != "" {
		if ancestors[target] {
			return nil, fmt.Errorf("cyclic recovery ancestry")
		}
		call, found, err := retainedResolveCall(root, target, calls)
		if err != nil || !found {
			return nil, fmt.Errorf("recovery ancestry is unavailable")
		}
		prior, err := resolvetool.ReadRequest(root, target)
		if err != nil || prior.StateDirectory != root || !reflect.DeepEqual(prior, request) {
			return nil, fmt.Errorf("recovery ancestry has a different private request")
		}
		ancestors[target] = true
		target = call.RecoveryOf
	}
	return ancestors, nil
}

func resolveResultSettlesRequest(result *resolvetool.Result, request resolvetool.Request) bool {
	if result.Outcome == "unknown" {
		return false
	}
	switch request.Capability {
	case "submit", "upload", "submit-goal", "answer":
		return result.OperationID != "" && result.OperationID == stringValue(request.Arguments["operation_id"]) && result.Capability == request.Capability
	case "continue-submit-goal":
		return result.OperationID != "" && result.Capability == request.Capability
	case "receive":
		var data struct {
			Destination string `json:"destination"`
		}
		_ = json.Unmarshal(result.Data, &data)
		return result.Capability == "receive" && (data.Destination != "" && data.Destination == stringValue(request.Arguments["destination"]) || receiveDestinationRefused(result))
	case "preflight", "workspace-tree", "observe", "wait", "pending", "receipt":
		return true
	case "download", "download-data", "download-workspace", "restore-bundle":
		return result.Capability == request.Capability
	default:
		return false
	}
}

func resolveReturnDestination(request resolvetool.Request) string {
	if request.Capability == "restore-bundle" {
		if restore, ok := request.Arguments["bundle_restore"].(map[string]any); ok {
			return stringValue(restore["destination"])
		}
	}
	return stringValue(request.Arguments["destination"])
}

func reconcileResolveAncestry(run *sdkWorkResolveRun, tool *sdkWorkResolveTool, operation resolvetool.Operation, target string) error {
	seen := map[string]bool{}
	for target != "" {
		if seen[target] {
			return fmt.Errorf("cyclic recovery ancestry; result retained privately")
		}
		seen[target] = true
		call, found, err := retainedResolveCall(run.StateDirectory, target, tool.Calls)
		if err != nil || !found {
			return fmt.Errorf("original recovery identity is unavailable; result retained privately")
		}
		request, err := resolvetool.ReadRequest(run.StateDirectory, target)
		if err != nil || request.StateDirectory != run.StateDirectory {
			return fmt.Errorf("original recovery scope is unavailable; result retained privately")
		}
		if !resolveResultSettlesRequest(operation.Result, request) {
			break
		}
		if (request.Capability == "receive" || request.Capability == "restore-bundle") && receiveDestinationRefused(operation.Result) &&
			(tool.ReceivedPath == resolveReturnDestination(request) || run.ReceivedPath == resolveReturnDestination(request)) {
			invalidateResolveReturn(run, tool)
		}
		if index := slices.IndexFunc(tool.Calls, func(value sdkWorkResolveCall) bool { return value.ID == target }); index >= 0 {
			tool.Calls[index].Reconciled = true
			tool.Calls[index].Applied = true
		}
		target = call.RecoveryOf
	}
	return nil
}
