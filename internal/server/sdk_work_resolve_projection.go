package server

import (
	"fmt"
	"slices"

	"github.com/kenotron-ms/chiso/internal/resolvetool"
)

// Recovery admission order is not production order: a late recovery still
// belongs to its original attempt. Direct receipts address the initial submit.
func resolveProjectionSource(root string, call sdkWorkResolveCall, calls []sdkWorkResolveCall) (sdkWorkResolveCall, int, error) {
	seen := map[string]bool{}
	for call.RecoveryOf != "" {
		if seen[call.ID] {
			return call, -1, fmt.Errorf("cyclic projection ancestry")
		}
		seen[call.ID] = true
		prior, found, err := retainedResolveCall(root, call.RecoveryOf, calls)
		if err != nil || !found {
			return call, -1, fmt.Errorf("projection ancestry is unavailable")
		}
		call = prior
	}
	if call.Capability == "receipt" {
		for i := len(calls) - 1; i >= 0; i-- {
			if calls[i].Capability == "submit-goal" || calls[i].Capability == "submit" {
				return calls[i], i, nil
			}
		}
	}
	return call, slices.IndexFunc(calls, func(value sdkWorkResolveCall) bool { return value.ID == call.ID }), nil
}

func resolveMaterialCapability(capability string) bool {
	return slices.Contains([]string{"receive", "restore-bundle", "download", "download-data", "download-workspace"}, capability)
}

func resolveReceiveGeneration(calls []sdkWorkResolveCall, sourceID string) (generation, latest int) {
	for _, call := range calls {
		if resolveMaterialCapability(call.Capability) {
			latest++
			if call.ID == sourceID {
				generation = latest
			}
		}
	}
	return
}

// Older app records have no watermark. Retained receive inputs identify their
// accepted destination without decoding historical response bodies. If legacy
// provenance is incomplete, protect the accepted state until a fresh receive.
func initializeResolveReceiveGeneration(run *sdkWorkResolveRun, tool *sdkWorkResolveTool) {
	if tool.ReceiveGenerationVersion == 2 {
		return
	}
	destination := tool.ReceivedPath
	if destination == "" {
		destination = run.ReceivedPath
	}
	legacyGeneration := tool.ReceiveGeneration
	ordinal, legacyOrdinal, mapped, accepted := 0, 0, 0, 0
	for _, call := range tool.Calls {
		if !resolveMaterialCapability(call.Capability) {
			continue
		}
		ordinal++
		if call.Capability == "receive" || call.Capability == "restore-bundle" {
			legacyOrdinal++
			if legacyGeneration == legacyOrdinal {
				mapped = ordinal
			}
		}
		if destination != "" {
			request, err := resolvetool.ReadRequest(run.StateDirectory, call.ID)
			if err == nil && request.StateDirectory == run.StateDirectory && resolveReturnDestination(request) == destination {
				accepted = ordinal
			}
		}
	}
	tool.ReceiveGenerationVersion = 2
	tool.ReceiveGeneration = 0
	switch {
	case accepted != 0:
		tool.ReceiveGeneration = accepted
	case mapped != 0:
		tool.ReceiveGeneration = mapped
	case tool.Received || legacyGeneration != 0:
		tool.ReceiveGeneration = ordinal + 1
	}
}

func resolveProjectionIsHistorical(run *sdkWorkResolveRun, tool *sdkWorkResolveTool, call sdkWorkResolveCall, result *resolvetool.Result) (bool, int, error) {
	source, sourceIndex, err := resolveProjectionSource(run.StateDirectory, call, tool.Calls)
	if err != nil {
		return false, 0, err
	}
	if resolveMaterialCapability(result.Capability) {
		initializeResolveReceiveGeneration(run, tool)
		generation, _ := resolveReceiveGeneration(tool.Calls, source.ID)
		return generation == 0 || generation < tool.ReceiveGeneration, generation, nil
	}
	if result.Capability == "submit" || result.Capability == "submit-goal" || result.Capability == "continue-submit-goal" {
		latest := -1
		for i, prior := range tool.Calls {
			if prior.Capability == "submit" || prior.Capability == "submit-goal" || prior.Capability == "continue-submit-goal" {
				latest = i
			}
		}
		return sourceIndex < 0 || sourceIndex < latest, 0, nil
	}
	return false, 0, nil
}

// Sequence survives read-history compaction. Legacy records are ordered by their
// retained admission ledger; preserve current facts conservatively at the latest
// already applied call without rereading potentially large response bodies.
func initializeResolveSequences(run *sdkWorkResolveRun, tool *sdkWorkResolveTool) bool {
	if tool.NextSequence != 0 {
		return false
	}
	for i := range tool.Calls {
		tool.Calls[i].Sequence = uint64(i + 1)
		tool.NextSequence = uint64(i + 1)
		if (run.Lifecycle != "" || run.ReportedOutcome != "") && tool.Calls[i].Applied {
			tool.ReportSequence = tool.Calls[i].Sequence
		}
	}
	return len(tool.Calls) != 0
}

func resolveReportSequence(root string, call sdkWorkResolveCall, calls []sdkWorkResolveCall, result *resolvetool.Result) (uint64, error) {
	// A recovered observation actually fetches current status again. Receiving
	// and preparation recovery instead replay their original immutable receipt.
	if result.Capability == "observe" || result.Capability == "wait" || result.Capability == "pending" || result.Capability == "monitor" {
		return call.Sequence, nil
	}
	source, _, err := resolveProjectionSource(root, call, calls)
	if err != nil {
		return 0, err
	}
	return source.Sequence, nil
}
