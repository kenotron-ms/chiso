package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/resolvetool"
)

type sdkWorkResolveSource struct {
	Repository string `json:"repository"`
	Revision   string `json:"revision"`
	BaseRef    string `json:"base_ref,omitempty"`
}

type sdkWorkResolveCall struct {
	Sequence            uint64 `json:"sequence,omitempty"`
	EffectiveCapability string `json:"effectiveCapability,omitempty"`
	RecoveryOf          string `json:"recoveryOf,omitempty"`
	Reconciled          bool   `json:"reconciled,omitempty"`
	Applied             bool   `json:"applied,omitempty"`
	ID                  string `json:"id"`
	ClientRef           string `json:"clientRef"`
	Capability          string `json:"capability"`
}

// Scope is app-owned. Full invocations, exact questions and private receipts
// remain in the private tool directory rather than public progress summaries.
type sdkWorkResolveTool struct {
	Monitor                  *sdkWorkResolveMonitor `json:"monitor,omitempty"`
	ReportObservedAt         time.Time              `json:"reportObservedAt,omitempty"`
	NextSequence             uint64                 `json:"nextSequence,omitempty"`
	ReportSequence           uint64                 `json:"reportSequence,omitempty"`
	ReceiveGeneration        int                    `json:"receiveGeneration,omitempty"`
	ReceiveGenerationVersion int                    `json:"receiveGenerationVersion,omitempty"`
	SubmissionDigest         string                 `json:"submissionDigest,omitempty"`
	Source                   sdkWorkResolveSource   `json:"source"`
	Model                    json.RawMessage        `json:"model"`
	Calls                    []sdkWorkResolveCall   `json:"calls"`
	Reference                json.RawMessage        `json:"reference,omitempty"`
	Continuation             string                 `json:"continuation,omitempty"`
	ContinuationParent       string                 `json:"continuationParent,omitempty"`
	Received                 bool                   `json:"received"`
	ReceivedPath             string                 `json:"receivedPath,omitempty"`
}

var resolveSourceRevision = regexp.MustCompile(`^[0-9a-f]{40}$`)

type resolveLocalModel struct {
	Provider       string  `json:"provider"`
	Model          string  `json:"model"`
	TimeoutSeconds float64 `json:"timeout_seconds"`
}

func parseResolveLocalModel(value any) (resolveLocalModel, error) {
	var model resolveLocalModel
	body, err := json.Marshal(value)
	if err != nil {
		return model, fmt.Errorf("explicit local model configuration required")
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&model) != nil || !slices.Contains([]string{"openai", "anthropic", "gemini", "copilot"}, model.Provider) || strings.TrimSpace(model.Model) == "" || len(model.Model) > 500 || strings.ContainsAny(model.Model, "\r\n") {
		return model, fmt.Errorf("local model requires provider and model, with optional timeout_seconds; credentials belong in the provider's private configuration")
	}
	if model.TimeoutSeconds == 0 {
		var fields map[string]json.RawMessage
		_ = json.Unmarshal(body, &fields)
		if _, supplied := fields["timeout_seconds"]; supplied {
			return model, fmt.Errorf("local model timeout_seconds must be greater than zero and at most 600")
		}
		model.TimeoutSeconds = 180
	}
	if model.TimeoutSeconds <= 0 || model.TimeoutSeconds > 600 {
		return model, fmt.Errorf("local model timeout_seconds must be greater than zero and at most 600")
	}
	return model, nil
}

func resolveEffectCapability(capability string) bool {
	return slices.Contains([]string{"submit", "upload", "download", "download-data", "download-workspace", "restore-bundle", "submit-goal", "continue-submit-goal", "answer", "receive"}, capability)
}

func resolveReadOnlyCapability(capability string) bool {
	return slices.Contains([]string{"receipt", "observe", "wait", "pending", "diagnostics", "workspace-tree"}, capability)
}

// Work, rather than the coordinator process, owns the service/source/model,
// effect scope and original invocation identity across coordinator recovery.
func (s *Server) handleSDKWorkResolve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		ClientRef        string               `json:"clientRef"`
		ExpectedRevision int                  `json:"expectedRevision"`
		Capability       string               `json:"capability"`
		Source           sdkWorkResolveSource `json:"source"`
		Arguments        map[string]any       `json:"arguments"`
		AnswerAuthorized bool                 `json:"answerAuthorized"`
	}
	if r.Method == http.MethodPost {
		// Body reads may wait for the client. Never hold the shared chat lock
		// while decoding, even for an otherwise authorized local caller.
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&req) != nil || decoder.Decode(&struct{}{}) != io.EOF || req.ClientRef == "" || len(req.ClientRef) > 200 {
			http.Error(w, "bounded clientRef and canonical capability arguments required", http.StatusBadRequest)
			return
		}
	}
	h := s.sdkChats
	h.mu.Lock()
	locked := true
	unlock := func() {
		if locked {
			locked = false
			h.mu.Unlock()
		}
	}
	defer unlock()
	writeError := func(message string, status int) {
		unlock()
		http.Error(w, message, status)
	}
	writeResponse := func(status int, value any) {
		unlock()
		writeSDKJSON(w, status, value)
	}
	item, err := h.resolveWorkReferenceLocked(r.PathValue("id"))
	if err != nil || item == nil {
		writeError("unknown Work reference", 404)
		return
	}
	actor := h.requestWorkActorLocked(r)
	if actor.Kind != "human" && actor.Kind != "external-tool" && (actor.Kind != "chat" || actor.SessionID != item.OwnerSessionID) {
		writeError("only the Work coordinator or a human can access its private Resolve operations", 403)
		return
	}
	if !resolveWork(item) || item.ResolveRun == nil {
		writeError("start Resolve Work to reserve its submission identity first", 409)
		return
	}
	root := item.ResolveRun.StateDirectory
	if r.Method == http.MethodGet {
		id := r.URL.Query().Get("call_id")
		if item.ResolveRun.Tool == nil {
			writeError("unknown Resolve invocation", 404)
			return
		}
		_, found, lookupErr := retainedResolveCall(root, id, item.ResolveRun.Tool.Calls)
		if lookupErr != nil {
			writeError("private invocation identity is unavailable; no operation was replayed", 500)
			return
		}
		if !found {
			writeError("unknown Resolve invocation", 404)
			return
		}
		operation, err := resolvetool.ReadOperation(root, id)
		if err != nil {
			writeError("Resolve invocation has no durable acknowledgement; inspect its private reservation before retrying", 409)
			return
		}
		if operation.Result != nil {
			if err = h.projectResolveResultLocked(item, operation); err != nil {
				writeError(err.Error(), 500)
				return
			}
		}
		writeResponse(200, operation)
		return
	}
	run := *item.ResolveRun
	tool := sdkWorkResolveTool{}
	if run.Tool != nil {
		tool = *run.Tool
		tool.Calls = slices.Clone(tool.Calls)
	}
	digest := sha256.Sum256([]byte(req.ClientRef))
	callID := run.OperationID + "-" + hex.EncodeToString(digest[:])
	retained, found, lookupErr := retainedResolveCall(root, callID, tool.Calls)
	if lookupErr != nil {
		writeError("private invocation identity is unavailable; no operation was replayed", 500)
		return
	}
	retryCalls := tool.Calls
	if found {
		retryCalls = append(slices.Clone(retryCalls), retained)
	}
	// Retries return the admitted operation. They never re-evaluate a new default
	// or re-invoke the library, including after a server restart.
	for _, call := range retryCalls {
		if call.ClientRef == req.ClientRef {
			if call.Capability != req.Capability {
				writeError("clientRef already identifies a different capability", 409)
				return
			}
			op, err := resolvetool.ReadOperation(root, call.ID)
			if err != nil {
				writeError("retained invocation needs receipt inspection; it was not replayed", 409)
				return
			}
			writeResponse(200, op)
			return
		}
	}
	if req.ExpectedRevision != item.Revision {
		writeError("Work changed; read its current revision", 409)
		return
	}
	finished := item.Status == "done" || item.Status == "cancelled"
	if finished && !resolveReadOnlyCapability(req.Capability) && req.Capability != "recover" {
		writeError("Work is finished", 409)
		return
	}
	args := req.Arguments
	if args == nil {
		args = map[string]any{}
	}
	originalKeys := make([]string, 0, len(args))
	for key := range args {
		originalKeys = append(originalKeys, key)
	}
	// Never accept a caller-substituted binding/reference, effect scope or ID.
	for _, key := range []string{"service", "ref", "allowed", "operation_id", "intent", "project_id", "project_name", "destination"} {
		if _, present := args[key]; present {
			writeError("Chiso supplies the frozen "+key+" field", 400)
			return
		}
	}
	allowedKeys := []string{}
	capability := req.Capability
	recoveryOf := ""
	var recoveryRequest resolvetool.Request
	service := ""
	switch req.Capability {
	case "preflight", "upload", "submit", "diagnostics", "workspace-tree", "download", "download-data", "download-workspace", "restore-bundle":
		allowedKeys, service, err = prepareResolveAPIRequest(item, &run, &tool, req.Capability, callID, req.Source, args)
		if err != nil {
			writeError(err.Error(), 409)
			return
		}
	case "submit-goal":
		if run.Phase != "not_submitted" && run.Phase != "failed" || len(tool.Reference) > 0 {
			writeError("submission already reserved; inspect its original receipt", 409)
			return
		}
		if strings.TrimSpace(req.Source.Repository) == "" || len(req.Source.Repository) > 2048 || !resolveSourceRevision.MatchString(req.Source.Revision) {
			writeError("explicit source repository and immutable 40-character revision required", 400)
			return
		}
		if tool.Source.Repository != "" && tool.Source != req.Source {
			writeError("the original source repository and revision are frozen", 409)
			return
		}
		model, ok := args["model"]
		if !ok {
			writeError("explicit local preparation model required", 400)
			return
		}
		parsedModel, err := parseResolveLocalModel(model)
		if err != nil {
			writeError(err.Error(), 400)
			return
		}
		tool.Source = req.Source
		if inputs, ok := args["inputs"].(map[string]any); ok {
			if err := prepareResolveRepositoryAccess(inputs, args, req.Source, run.OperationID, item.Execution.Allowed, true); err != nil {
				writeError(err.Error(), 409)
				return
			}
		}
		if len(tool.Model) > 0 {
			frozen, err := parseResolveLocalModel(tool.Model)
			if err != nil || frozen != parsedModel {
				writeError("the original preparation model is frozen", 409)
				return
			}
		} else {
			tool.Model, _ = json.Marshal(parsedModel)
		}
		args["model"] = tool.Model
		allowedKeys = []string{"inputs", "model", "context", "materials", "archive_path", "archive_members", "repository_access", "repository_accesses", "capabilities", "worker_bundle", "service_connections"}
		args["service"] = item.Execution.Service
		service = item.Execution.Service
		args["operation_id"] = run.OperationID
		args["intent"] = item.GoalCondition
		args["allowed"] = item.Execution.Allowed
		if item.Execution.ProjectID != "" {
			args["project_id"] = item.Execution.ProjectID
		}
		args["context"] = fmt.Sprintf("Explicit source: %s at immutable revision %s.\n%s", req.Source.Repository, req.Source.Revision, stringValue(args["context"]))
		run.Phase = "preparing"
	case "continue-submit-goal":
		if !req.AnswerAuthorized {
			writeError("authorization for these exact retained questions and answers is required", 403)
			return
		}
		allowedKeys = []string{"snapshot", "answers"}
		if tool.Continuation == "" || args["snapshot"] != tool.Continuation {
			writeError("use the exact retained continuation and answer its question IDs", 409)
			return
		}
		args["operation_id"] = tool.ContinuationParent
		args["allowed"] = item.Execution.Allowed
		args["model"] = tool.Model
	case "receipt":
		allowedKeys = []string{"include_history"}
		args["operation_id"] = run.OperationID
	case "recover":
		allowedKeys = []string{"call_id"}
		recoveryOf = stringValue(args["call_id"])
		_, found, lookupErr := retainedResolveCall(root, recoveryOf, tool.Calls)
		if lookupErr != nil {
			writeError("private invocation identity is unavailable; no operation was replayed", 500)
			return
		}
		if !found {
			writeError("recovery requires one exact original Work invocation", 404)
			return
		}
		previous, err := resolvetool.ReadOperation(root, recoveryOf)
		if err == nil && previous.State == "running" {
			writeError("the original invocation is still running; poll its handle", 409)
			return
		}
		retained, err := resolvetool.ReadRequest(root, recoveryOf)
		if err != nil {
			writeError("original private invocation request is unavailable; no operation was replayed", 409)
			return
		}
		if retained.StateDirectory != root {
			writeError("retained invocation has a different private scope", 409)
			return
		}
		recoveryRequest = retained
		args = retained.Arguments
		capability = retained.Capability
		if slices.Contains([]string{"download", "download-data", "download-workspace", "restore-bundle"}, capability) && err == nil && previous.State == "returned" && previous.Result != nil && previous.Result.Outcome != "unknown" {
			// Local retrieval has no upstream retry receipt. A settled app
			// operation is its receipt; do not rewrite an existing return.
			destination := resolveReturnDestination(retained)
			if info, statErr := os.Lstat(destination); statErr == nil {
				if info.Mode()&os.ModeSymlink != 0 || capability == "restore-bundle" && !info.IsDir() || capability != "restore-bundle" && !info.Mode().IsRegular() {
					writeError("original return has an unexpected file type", 409)
					return
				}
				if err := h.projectResolveResultLocked(item, previous); err != nil {
					writeError(err.Error(), 500)
					return
				}
				writeResponse(200, previous)
				return
			}
		}
		switch capability {
		case "submit", "upload", "submit-goal", "answer":
			// Public receipt inspection never reissues a create or answer.
			capability = "receipt"
			args = map[string]any{"operation_id": retained.Arguments["operation_id"], "include_history": true}
		case "continue-submit-goal":
			// The public continuation contract derives its own append-only attempt
			// identity and returns retained attempts without replaying effects.
			// No answer, model, snapshot or effect field may change here.
		case "receive", "restore-bundle", "download", "download-data", "download-workspace":
			destination := resolveReturnDestination(retained)
			info, statErr := os.Lstat(destination)
			directory := capability == "receive" || capability == "restore-bundle"
			if statErr != nil && !os.IsNotExist(statErr) || statErr == nil && (info.Mode()&os.ModeSymlink != 0 || directory && !info.IsDir() || !directory && !info.Mode().IsRegular()) {
				writeError("original receive destination cannot be inspected safely", 409)
				return
			}
			if os.IsNotExist(statErr) && (tool.ReceivedPath == destination || run.ReceivedPath == destination) {
				invalidateResolveReturn(&run, &tool)
			}
			// Let the canonical receiver exclusively create an absent destination
			// or validate/reuse its existing receipt. It never overwrites an
			// incomplete directory. Preserve this exact original request.
		case "preflight", "diagnostics", "workspace-tree", "observe", "wait", "pending", "receipt":
			// Canonical retrieval requires exclusive destination creation. An
			// existing incomplete return is refused, never overwritten.
		default:
			writeError("this invocation has no supported recovery operation", 409)
			return
		}
	case "observe", "wait", "pending", "answer", "receive":
		if len(tool.Reference) == 0 {
			writeError("no accepted reference; inspect the original submission receipt", 409)
			return
		}
		args["ref"] = tool.Reference
		switch req.Capability {
		case "observe":
		case "wait":
			allowedKeys = []string{"timeout_seconds", "interval_seconds"}
			args["timeout_seconds"] = 45
		case "pending":
			allowedKeys = []string{"request_id"}
		case "answer":
			if !req.AnswerAuthorized {
				writeError("authorization for this exact presented request and answer is required", 403)
				return
			}
			allowedKeys = []string{"request_id", "presented", "answer"}
			args["operation_id"] = callID
			args["allowed"] = []string{"answer"}
		case "receive":
			allowedKeys = []string{"base_repo", "restoration_limits"}
			args["destination"] = filepath.Join(root, "returns", hex.EncodeToString(digest[:]))
			args["model"] = tool.Model
		}
	default:
		writeError("unsupported Work Resolve capability", 400)
		return
	}
	if finished && !resolveReadOnlyCapability(capability) {
		writeError("Finished Work supports inspection only", 409)
		return
	}
	for _, key := range originalKeys {
		if !slices.Contains(allowedKeys, key) {
			writeError("unsupported capability argument: "+key, 400)
			return
		}
	}
	if req.Capability == "submit-goal" || req.Capability == "submit" {
		body, _ := json.Marshal(args)
		digest := sha256.Sum256(body)
		fingerprint := hex.EncodeToString(digest[:])
		if tool.SubmissionDigest != "" && tool.SubmissionDigest != fingerprint {
			writeError("submission source/model/materials and scope are frozen; recover the original setup", 409)
			return
		}
		tool.SubmissionDigest = fingerprint
	}
	// Mutations and receiving wait for admitted calls to return. Unknown calls
	// may be inspected by receipt/observe/pending without starting another effect.
	if resolveEffectCapability(capability) {
		ancestors := map[string]bool{}
		if recoveryOf != "" {
			ancestors, err = resolveRecoveryAncestry(root, recoveryOf, tool.Calls, recoveryRequest)
			if err != nil {
				writeError(err.Error(), 409)
				return
			}
		}
		for i, prior := range tool.Calls {
			if prior.Reconciled {
				continue
			}
			effective, scopeErr := effectiveResolveCall(root, prior)
			if scopeErr != nil {
				writeError(scopeErr.Error(), 409)
				return
			}
			tool.Calls[i].EffectiveCapability = effective
			if !resolveEffectCapability(effective) || prior.ID == recoveryOf {
				continue
			}
			op, readErr := resolvetool.ReadOperation(root, prior.ID)
			if readErr != nil || op.State == "running" || !ancestors[prior.ID] && (op.State != "returned" || op.Result == nil || op.Result.Outcome == "unknown") {
				writeError("an earlier invocation is running or uncertain; inspect its retained receipt", 409)
				return
			}
			if op.State == "returned" && op.Result != nil && op.Result.Outcome != "unknown" {
				tool.Calls[i].Reconciled = true
			}
		}
	}
	if resolveAPICapability(req.Capability) || req.Capability == "submit-goal" || req.Capability == "receive" || req.Capability == "recover" && capability == "receive" {
		// The canonical receiver exclusively creates the destination itself,
		// but expects its parent to exist. Prepare private storage before any
		// submission, and also cover runs admitted before this app version.
		if err := os.MkdirAll(filepath.Join(root, "returns"), 0700); err != nil {
			writeError("private Resolve return storage is unavailable; check the Work state directory and its permissions", http.StatusInternalServerError)
			return
		}
	}
	bindingsDirectory, err := h.executionBindingsDirectoryLocked(item.Execution)
	if err != nil {
		writeError(err.Error(), 409)
		return
	}
	client := resolveClient()
	// Canonical receipt inspection must not depend on current credentials or
	// metadata availability; it never acquires network credentials.
	if capability != "receipt" {
		client, err = h.resolveExecutionClientLocked(r.Context(), item.Execution)
		if err != nil {
			writeError(err.Error(), 409)
			return
		}
	}
	tool.Calls, err = compactResolveReads(root, tool.Calls)
	if err != nil {
		writeError("private observation history could not be retained; no operation was started", 500)
		return
	}
	initializeResolveSequences(&run, &tool)
	initializeResolveReceiveGeneration(&run, &tool)
	tool.NextSequence++
	call := sdkWorkResolveCall{Sequence: tool.NextSequence, ID: callID, ClientRef: req.ClientRef, Capability: req.Capability, EffectiveCapability: capability, RecoveryOf: recoveryOf}
	tool.Calls = append(tool.Calls, call)
	if (req.Capability == "submit" || req.Capability == "submit-goal") && tool.Monitor == nil {
		tool.Monitor = &sdkWorkResolveMonitor{}
	}
	run.Tool = &tool
	copy := *item
	copy.ResolveRun = &run
	copy.Revision++
	copy.UpdatedAt = time.Now().UTC()
	if err = h.saveWorkLocked(&copy); err != nil {
		writeError(err.Error(), 500)
		return
	}
	operation, err := client.Begin(root, callID, resolvetool.Request{
		Capability: capability, StateDirectory: root, Service: service, Arguments: args, BindingsDirectory: bindingsDirectory,
	})
	if err != nil {
		writeError("Resolve reservation could not be acknowledged; inspect its original receipt before retrying", 409)
		return
	}
	writeResponse(http.StatusAccepted, operation)
}

// A canonical refusal of an incomplete local return settles retrieval uncertainty,
// not hosted execution. Keep the original directory and allow an explicit fresh
// receive with its own destination; this never authorizes a new hosted create.
func receiveDestinationRefused(result *resolvetool.Result) bool {
	if !resolveMaterialCapability(result.Capability) || result.Outcome != "failed" {
		return false
	}
	var issues []struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(result.Issues, &issues) != nil {
		return false
	}
	for _, issue := range issues {
		if issue.Code == "destination_exists" {
			return true
		}
	}
	return false
}

func invalidateResolveReturn(run *sdkWorkResolveRun, tool *sdkWorkResolveTool) {
	tool.Received = false
	tool.ReceivedPath = ""
	run.ReceivedPath = ""
	run.Verification = ""
	if run.Phase == "verified" || run.Phase == "received" {
		run.Phase = "submitted"
		if slices.Contains([]string{"completed", "failed", "cancelled"}, run.Lifecycle) {
			run.Phase = "finished"
		}
	}
}

func stringValue(value any) string { result, _ := value.(string); return result }

func (h *sdkChatHost) projectResolveResultLocked(item *sdkWorkItem, operation resolvetool.Operation) error {
	if item.ResolveRun == nil || item.ResolveRun.Tool == nil {
		return nil
	}
	run := *item.ResolveRun
	tool := *run.Tool
	tool.Calls = slices.Clone(tool.Calls)
	index := slices.IndexFunc(tool.Calls, func(call sdkWorkResolveCall) bool { return call.ID == operation.ID })
	if index < 0 {
		return nil
	}
	migrated := initializeResolveSequences(&run, &tool)
	if tool.Calls[index].Applied {
		if migrated {
			run.Tool = &tool
			return h.saveResolveProjectionLocked(item, &run)
		}
		return nil
	}
	tool.Calls[index].Applied = true
	if tool.Calls[index].EffectiveCapability == "" {
		effective, err := effectiveResolveCall(run.StateDirectory, tool.Calls[index])
		if err != nil {
			return err
		}
		tool.Calls[index].EffectiveCapability = effective
	}
	if operation.State == "returned" && operation.Result.Outcome != "unknown" {
		tool.Calls[index].Reconciled = true
		if err := reconcileResolveAncestry(&run, &tool, operation, tool.Calls[index].RecoveryOf); err != nil {
			return err
		}
	}
	if tool.Calls[index].EffectiveCapability == "receipt" && operation.Result.OperationID == run.OperationID && operation.Result.Outcome != "unknown" {
		for i := range tool.Calls {
			if tool.Calls[i].Capability == "submit-goal" || tool.Calls[i].Capability == "submit" {
				tool.Calls[i].Reconciled = true
				tool.Calls[i].Applied = true
			}
		}
	}
	// Reading a historical result may settle its own receipt, but cannot roll
	// back questions, lifecycle, destination or acceptance from a newer attempt.
	historical, receiveGeneration, err := resolveProjectionIsHistorical(&run, &tool, tool.Calls[index], operation.Result)
	if err != nil {
		return err
	}
	if historical {
		run.Tool = &tool
		return h.saveResolveProjectionLocked(item, &run)
	}
	var data struct {
		Ref             json.RawMessage `json:"ref"`
		Continuation    string          `json:"continuation_snapshot"`
		Lifecycle       string          `json:"lifecycle"`
		Destination     string          `json:"destination"`
		Delivery        string          `json:"delivery"`
		GoalOutcome     string          `json:"goal_outcome"`
		ReportedOutcome string          `json:"reported_outcome"`
		Reused          bool            `json:"reused"`
		Material        struct {
			Path string `json:"path"`
		} `json:"material"`
	}
	if json.Unmarshal(operation.Result.Data, &data) != nil {
		return nil
	}
	if slices.Contains([]string{"download", "download-data", "download-workspace"}, operation.Result.Capability) &&
		slices.Contains([]string{"completed", "partial"}, operation.Result.Outcome) && data.Material.Path != "" {
		request, err := resolvetool.ReadRequest(run.StateDirectory, operation.ID)
		if err != nil || request.StateDirectory != run.StateDirectory || resolveReturnDestination(request) != data.Material.Path {
			return fmt.Errorf("download destination differs from its private invocation")
		}
		data.Destination = data.Material.Path
		data.Delivery = "retrieved_materials"
	}
	if len(data.Ref) > 0 && string(data.Ref) != "null" {
		if len(tool.Reference) > 0 && !equalResolveReference(tool.Reference, data.Ref) {
			return fmt.Errorf("Resolve returned a different reference; original retained")
		}
		tool.Reference = data.Ref
		run.Reference = data.Ref
		if !slices.Contains([]string{"received", "verified", "finished"}, run.Phase) {
			run.Phase = "submitted"
		}
	}
	if data.Continuation != "" && len(tool.Reference) == 0 {
		tool.Continuation = data.Continuation
		tool.ContinuationParent = operation.Result.OperationID
		run.Snapshot = data.Continuation
		run.Phase = "needs_input"
	}
	if len(tool.Reference) > 0 {
		tool.Continuation = ""
		tool.ContinuationParent = ""
	}
	reportSequence, err := resolveReportSequence(run.StateDirectory, tool.Calls[index], tool.Calls, operation.Result)
	if err != nil {
		return err
	}
	// Canonical goal_outcome describes caller verification. Hosted success is
	// attributed separately in reported_outcome; a download/restoration's
	// unverified marker must not replace the hosted report.
	reportedOutcome := data.ReportedOutcome
	if reportedOutcome == "" && data.GoalOutcome != "unverified" && !resolveAPICapability(operation.Result.Capability) && operation.Result.Capability != "receive" {
		reportedOutcome = data.GoalOutcome // Older retained observation format.
	}
	observedAt := resolveResultObservedAt(operation.Result)
	fresh := observedAt.IsZero() && tool.ReportObservedAt.IsZero() || !observedAt.IsZero() && !observedAt.Before(tool.ReportObservedAt)
	ordered := reportSequence >= tool.ReportSequence
	if !observedAt.IsZero() && !tool.ReportObservedAt.IsZero() {
		// A long native wait may finish after a later-admitted manual read.
		// Actual collection time owns freshness; admission order is a fallback.
		ordered = fresh
	}
	if ordered && fresh && (data.Lifecycle != "" || reportedOutcome != "") {
		tool.ReportSequence = max(reportSequence, tool.ReportSequence)
		if !observedAt.IsZero() {
			tool.ReportObservedAt = observedAt
		}
		if data.Lifecycle != "" {
			if !resolveTerminalLifecycle(run.Lifecycle) || resolveTerminalLifecycle(data.Lifecycle) {
				run.Lifecycle = data.Lifecycle
			}
			if slices.Contains([]string{"completed", "failed", "cancelled"}, data.Lifecycle) && !slices.Contains([]string{"received", "verified"}, run.Phase) {
				run.Phase = "finished"
			}
		}
		if reportedOutcome != "" {
			run.ReportedOutcome = reportedOutcome
		}
	}
	if operation.Result.Capability == "upload" && operation.Result.Outcome == "completed" && len(tool.Reference) == 0 && tool.SubmissionDigest == "" && run.Phase == "uncertain" {
		run.Phase = "preparing"
	}

	// An inconclusive read is a client observation, not a reversal of received
	// material or independent caller acceptance. Uncertain effects stay fenced.
	if operation.Result.Outcome == "unknown" && resolveEffectCapability(operation.Result.Capability) && run.Phase != "verified" {
		run.Phase = "uncertain"
	}
	if operation.Result.Outcome == "failed" && len(tool.Reference) == 0 && slices.Contains([]string{"submit", "submit-goal", "continue-submit-goal"}, operation.Result.Capability) {
		run.Phase = "failed"
	}
	// A fresh canonical receive at a formerly verified path is new material,
	// even when a directory disappeared between admission and library entry.
	if resolveMaterialCapability(operation.Result.Capability) && data.Destination != "" && !data.Reused &&
		(tool.ReceivedPath == data.Destination || run.ReceivedPath == data.Destination) {
		invalidateResolveReturn(&run, &tool)
	}
	// receive may return useful partial work. Neither client completion nor this
	// projection grants independent caller acceptance or closes Work.
	if resolveMaterialCapability(operation.Result.Capability) && slices.Contains([]string{"completed", "partial"}, operation.Result.Outcome) && data.Destination != "" && slices.Contains([]string{"retrieved_materials", "restored_exact_revision", "declared_pr"}, data.Delivery) {
		recordedDestination := tool.ReceivedPath
		if recordedDestination == "" {
			// Older app records must recover through a canonical receipt before
			// completion can trust their reported destination.
			recordedDestination = run.ReceivedPath
		}
		sameReturn := data.Reused && tool.Received && recordedDestination == data.Destination && run.ReceivedPath == data.Destination
		tool.ReceiveGeneration = receiveGeneration
		tool.Received = true
		tool.ReceivedPath = data.Destination
		run.ReceivedPath = data.Destination
		// Re-reading the canonical receipt for the same material does not undo
		// the caller's independent decision. A new return requires new proof.
		if run.Phase != "verified" || !sameReturn {
			run.Phase = "received"
			if !sameReturn {
				run.Verification = ""
			}
		}
	}
	if operation.Result.Capability == "monitor" {
		if err := projectResolveMonitor(&run, &tool, operation); err != nil {
			return err
		}
	}
	run.Tool = &tool
	return h.saveResolveProjectionLocked(item, &run)
}

func (h *sdkChatHost) saveResolveProjectionLocked(item *sdkWorkItem, run *sdkWorkResolveRun) error {
	if reflect.DeepEqual(item.ResolveRun, run) {
		return nil
	}
	copy := *item
	copy.ResolveRun = run
	copy.Revision++
	copy.UpdatedAt = time.Now().UTC()
	return h.saveWorkLocked(&copy)
}

// Readiness is local-only. A loadable library is not evidence of a working
// credential, selected service, local model or hosted execution environment.
func (s *Server) handleSDKResolveReadiness(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	client := resolvetool.Client{Python: os.Getenv("CHISO_RESOLVE_PYTHON")}
	result, err := client.Invoke(ctx, resolvetool.Request{Capability: "readiness"})
	if err != nil {
		writeSDKJSON(w, http.StatusServiceUnavailable, map[string]string{
			"code":    "resolve_client_unavailable",
			"message": "Install the Resolve client in Sandboxes.",
		})
		return
	}
	writeSDKJSON(w, http.StatusOK, result)
}

// Only the project's linked service is inspected. The canonical library owns
// account authentication and member-project discovery; no model or effects run.
func (s *Server) handleSDKResolveProjects(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	h := s.sdkChats
	id := r.PathValue("id")
	h.mu.Lock()
	project := h.projects[id]
	if project == nil {
		h.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	linked := project.WorkResolveExecution
	if linked == nil && project.WorkExecution != nil && project.WorkExecution.Target == "resolve" {
		linked = project.WorkExecution
	}
	if linked == nil || linked.Service == "" {
		h.mu.Unlock()
		http.Error(w, "Resolve is not connected to this project", http.StatusConflict)
		return
	}
	service, version := linked.Service, project.WorkControlVersion
	client, err := h.resolveExecutionClientLocked(r.Context(), linked)
	if err != nil {
		h.mu.Unlock()
		http.Error(w, err.Error(), 409)
		return
	}
	bindingsDirectory, err := h.executionBindingsDirectoryLocked(linked)
	if err != nil {
		h.mu.Unlock()
		http.Error(w, err.Error(), 409)
		return
	}
	if version == 0 {
		version = 1
	}
	h.mu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	result, err := client.Invoke(ctx, resolvetool.Request{
		Capability: "projects", StateDirectory: filepath.Join(h.dir, "resolve-projects", id), BindingsDirectory: bindingsDirectory,
		Arguments: map[string]any{"service": service},
	})
	if err != nil || result.Outcome != "completed" {
		http.Error(w, "Resolve projects could not be loaded. The configured selection is unchanged.", http.StatusServiceUnavailable)
		return
	}
	h.mu.Lock()
	current := h.projects[id]
	currentVersion := 0
	if current != nil {
		currentVersion = current.WorkControlVersion
		if currentVersion == 0 {
			currentVersion = 1
		}
	}
	unchanged := current != nil && currentVersion == version
	h.mu.Unlock()
	if !unchanged {
		http.Error(w, "project configuration changed while loading Resolve projects", http.StatusConflict)
		return
	}
	var catalog struct {
		Projects []struct {
			ID       string `json:"project_id"`
			Name     string `json:"name"`
			Archived bool   `json:"archived"`
		} `json:"projects"`
	}
	if json.Unmarshal(result.Data, &catalog) != nil {
		http.Error(w, "Resolve returned an invalid project catalog", http.StatusBadGateway)
		return
	}
	if catalog.Projects == nil {
		writeSDKJSON(w, http.StatusOK, map[string]any{"version": version, "projects": []any{}})
		return
	}
	writeSDKJSON(w, http.StatusOK, map[string]any{"version": version, "projects": catalog.Projects})
}
