package server

import (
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
}

type sdkWorkResolveCall struct {
	Reconciled bool   `json:"reconciled,omitempty"`
	Applied    bool   `json:"applied,omitempty"`
	ID         string `json:"id"`
	ClientRef  string `json:"clientRef"`
	Capability string `json:"capability"`
}

// Scope is app-owned. Full invocations, exact questions and private receipts
// remain in the private tool directory rather than public progress summaries.
type sdkWorkResolveTool struct {
	SubmissionDigest   string               `json:"submissionDigest,omitempty"`
	Source             sdkWorkResolveSource `json:"source"`
	Model              json.RawMessage      `json:"model"`
	Calls              []sdkWorkResolveCall `json:"calls"`
	Reference          json.RawMessage      `json:"reference,omitempty"`
	Continuation       string               `json:"continuation,omitempty"`
	ContinuationParent string               `json:"continuationParent,omitempty"`
	Received           bool                 `json:"received"`
}

var resolveSourceRevision = regexp.MustCompile(`^[0-9a-f]{40}$`)

// Work, rather than the coordinator process, owns the service/source/model,
// effect scope and original invocation identity across coordinator recovery.
func (s *Server) handleSDKWorkResolve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	h := s.sdkChats
	h.mu.Lock()
	defer h.mu.Unlock()
	item, err := h.resolveWorkReferenceLocked(r.PathValue("id"))
	if err != nil || item == nil {
		http.Error(w, "unknown Work reference", 404)
		return
	}
	actor := h.requestWorkActorLocked(r)
	if actor.Kind != "human" && actor.Kind != "external-tool" && (actor.Kind != "chat" || actor.SessionID != item.OwnerSessionID) {
		http.Error(w, "only the Work coordinator or a human can access its private Resolve operations", 403)
		return
	}
	if !resolveWork(item) || item.ResolveRun == nil {
		http.Error(w, "start Resolve Work to reserve its submission identity first", 409)
		return
	}
	root := item.ResolveRun.StateDirectory
	if r.Method == http.MethodGet {
		id := r.URL.Query().Get("call_id")
		if item.ResolveRun.Tool == nil || !slices.ContainsFunc(item.ResolveRun.Tool.Calls, func(call sdkWorkResolveCall) bool { return call.ID == id }) {
			http.Error(w, "unknown Resolve invocation", 404)
			return
		}
		operation, err := resolvetool.ReadOperation(root, id)
		if err != nil {
			http.Error(w, "Resolve invocation has no durable acknowledgement; inspect its private reservation before retrying", 409)
			return
		}
		if operation.Result != nil {
			if err = h.projectResolveResultLocked(item, operation); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
		}
		writeSDKJSON(w, 200, operation)
		return
	}
	var req struct {
		ClientRef        string               `json:"clientRef"`
		ExpectedRevision int                  `json:"expectedRevision"`
		Capability       string               `json:"capability"`
		Source           sdkWorkResolveSource `json:"source"`
		Arguments        map[string]any       `json:"arguments"`
		AnswerAuthorized bool                 `json:"answerAuthorized"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req) != nil || req.ClientRef == "" || len(req.ClientRef) > 200 {
		http.Error(w, "bounded clientRef and canonical capability arguments required", 400)
		return
	}
	run := *item.ResolveRun
	tool := sdkWorkResolveTool{}
	if run.Tool != nil {
		tool = *run.Tool
		tool.Calls = slices.Clone(tool.Calls)
	}
	// Retries return the admitted operation. They never re-evaluate a new default
	// or re-invoke the library, including after a server restart.
	for _, call := range tool.Calls {
		if call.ClientRef == req.ClientRef {
			if call.Capability != req.Capability {
				http.Error(w, "clientRef already identifies a different capability", 409)
				return
			}
			op, err := resolvetool.ReadOperation(root, call.ID)
			if err != nil {
				http.Error(w, "retained invocation needs receipt inspection; it was not replayed", 409)
				return
			}
			writeSDKJSON(w, 200, op)
			return
		}
	}
	if req.ExpectedRevision != item.Revision {
		http.Error(w, "Work changed; read its current revision", 409)
		return
	}
	if item.Status == "done" || item.Status == "cancelled" {
		http.Error(w, "Work is finished", 409)
		return
	}
	if len(tool.Calls) >= 500 {
		http.Error(w, "Resolve invocation history limit reached; inspect retained operations", 409)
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
			http.Error(w, "Chiso supplies the frozen "+key+" field", 400)
			return
		}
	}
	digest := sha256.Sum256([]byte(req.ClientRef))
	callID := run.OperationID + "-" + hex.EncodeToString(digest[:])
	allowedKeys := []string{}
	switch req.Capability {
	case "submit-goal":
		if run.Phase != "not_submitted" && run.Phase != "failed" || len(tool.Reference) > 0 {
			http.Error(w, "submission already reserved; inspect its original receipt", 409)
			return
		}
		if strings.TrimSpace(req.Source.Repository) == "" || len(req.Source.Repository) > 2048 || !resolveSourceRevision.MatchString(req.Source.Revision) {
			http.Error(w, "explicit source repository and immutable 40-character revision required", 400)
			return
		}
		model, ok := args["model"]
		if !ok {
			http.Error(w, "explicit local preparation model required", 400)
			return
		}
		tool.Source = req.Source
		tool.Model, _ = json.Marshal(model)
		allowedKeys = []string{"inputs", "model", "context", "materials", "archive_path", "archive_members", "repository_access", "repository_accesses", "capabilities", "worker_bundle", "service_connections"}
		args["service"] = item.Execution.Service
		args["operation_id"] = run.OperationID
		args["intent"] = item.GoalCondition
		args["allowed"] = item.Execution.Allowed
		if item.Execution.ProjectID != "" {
			args["project_id"] = item.Execution.ProjectID
		}
		args["context"] = fmt.Sprintf("Explicit source: %s at immutable revision %s.\n%s", req.Source.Repository, req.Source.Revision, stringValue(args["context"]))
		run.Phase = "preparing"
	case "continue-submit-goal":
		allowedKeys = []string{"snapshot", "answers"}
		if tool.Continuation == "" || args["snapshot"] != tool.Continuation {
			http.Error(w, "use the exact retained continuation and answer its question IDs", 409)
			return
		}
		args["operation_id"] = tool.ContinuationParent
		args["allowed"] = item.Execution.Allowed
		args["model"] = tool.Model
	case "receipt":
		allowedKeys = []string{"include_history"}
		args["operation_id"] = run.OperationID
	case "observe", "wait", "pending", "answer", "receive":
		if len(tool.Reference) == 0 {
			http.Error(w, "no accepted reference; inspect the original submission receipt", 409)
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
				http.Error(w, "authorization for this exact presented request and answer is required", 403)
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
		http.Error(w, "unsupported Work Resolve capability", 400)
		return
	}
	for _, key := range originalKeys {
		if !slices.Contains(allowedKeys, key) {
			http.Error(w, "unsupported capability argument: "+key, 400)
			return
		}
	}
	if req.Capability == "submit-goal" {
		body, _ := json.Marshal(args)
		digest := sha256.Sum256(body)
		fingerprint := hex.EncodeToString(digest[:])
		if tool.SubmissionDigest != "" && tool.SubmissionDigest != fingerprint {
			http.Error(w, "submission source/model/materials and scope are frozen; recover the original setup", 409)
			return
		}
		tool.SubmissionDigest = fingerprint
	}
	// Mutations and receiving wait for admitted calls to return. Unknown calls
	// may be inspected by receipt/observe/pending without starting another effect.
	if slices.Contains([]string{"submit-goal", "continue-submit-goal", "answer", "receive"}, req.Capability) {
		for _, prior := range tool.Calls {
			op, readErr := resolvetool.ReadOperation(root, prior.ID)
			if readErr != nil || op.State != "returned" && !prior.Reconciled {
				http.Error(w, "an earlier invocation is running or uncertain; inspect its retained receipt", 409)
				return
			}
		}
	}
	call := sdkWorkResolveCall{ID: callID, ClientRef: req.ClientRef, Capability: req.Capability}
	tool.Calls = append(tool.Calls, call)
	run.Tool = &tool
	copy := *item
	copy.ResolveRun = &run
	copy.Revision++
	copy.UpdatedAt = time.Now().UTC()
	if err = h.saveWorkLocked(&copy); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	service := ""
	if req.Capability == "submit-goal" {
		service = item.Execution.Service
	}
	operation, err := (resolvetool.Client{Python: os.Getenv("CHISO_RESOLVE_PYTHON")}).Begin(root, callID, resolvetool.Request{
		Capability: req.Capability, StateDirectory: root, Service: service, Arguments: args,
	})
	if err != nil {
		http.Error(w, "Resolve reservation could not be acknowledged; inspect its original receipt before retrying", 409)
		return
	}
	writeSDKJSON(w, http.StatusAccepted, operation)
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
	if index < 0 || tool.Calls[index].Applied {
		return nil
	}
	tool.Calls[index].Applied = true
	if tool.Calls[index].Capability == "receipt" && operation.Result.OperationID == run.OperationID && operation.Result.Outcome != "unknown" {
		for i := range tool.Calls {
			if tool.Calls[i].Capability == "submit-goal" {
				tool.Calls[i].Reconciled = true
				tool.Calls[i].Applied = true
			}
		}
	}
	var data struct {
		Ref          json.RawMessage `json:"ref"`
		Continuation string          `json:"continuation_snapshot"`
		Lifecycle    string          `json:"lifecycle"`
		Destination  string          `json:"destination"`
	}
	if json.Unmarshal(operation.Result.Data, &data) != nil {
		return nil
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
	if data.Continuation != "" {
		tool.Continuation = data.Continuation
		tool.ContinuationParent = operation.Result.OperationID
		run.Snapshot = data.Continuation
		run.Phase = "needs_input"
	}
	if data.Lifecycle != "" {
		run.Lifecycle = data.Lifecycle
	}
	if operation.Result.Outcome == "unknown" {
		run.Phase = "uncertain"
	}
	if operation.Result.Outcome == "failed" && len(tool.Reference) == 0 && slices.Contains([]string{"submit-goal", "continue-submit-goal"}, tool.Calls[index].Capability) {
		run.Phase = "failed"
	}
	// receive may return useful partial work. Neither client completion nor this
	// projection grants independent caller acceptance or closes Work.
	if operation.Result.Capability == "receive" && slices.Contains([]string{"completed", "partial"}, operation.Result.Outcome) && data.Destination != "" {
		tool.Received = true
		run.ReceivedPath = data.Destination
		run.Phase = "received"
	}
	run.Tool = &tool
	if reflect.DeepEqual(item.ResolveRun, &run) {
		return nil
	}
	copy := *item
	copy.ResolveRun = &run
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
			"message": "Set CHISO_RESOLVE_PYTHON to a Python environment containing amplifier-smart-tool-resolve[agent]. No service was contacted.",
		})
		return
	}
	writeSDKJSON(w, http.StatusOK, result)
}
