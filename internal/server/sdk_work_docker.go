package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/dockersandbox"
)

func dockerWork(item *sdkWorkItem) bool {
	return item != nil && item.Execution != nil && item.Execution.Target == "docker"
}
func dockerAcceptanceReady(item *sdkWorkItem) bool {
	return dockerWork(item) && item.DockerRun != nil && item.DockerRun.Phase == "verified" && item.DockerRun.Cleaned && item.DockerRun.ReceivedPath != ""
}

const workDockerInstructions = `

When Work.execution.target is docker, implementation must execute in its selected Docker sandbox. Use run_docker_work with submit, observe, receive, cleanup and verify. Read the Work first. Supply its project source repository and immutable Git revision, explicit output files and selected Codex model. Never run implementation on the host or switch harness/target. The worker uses the actual native Codex goal through the shared adapter; no continuation loop is permitted. Reuse the original run and reconcile observations after lost acknowledgement or restart; never submit another run. Observe actual terminal state, receive the exact declared files, independently inspect them against every filed check, verify teardown, then record verify with concrete evidence and the outcome in Work. Container success alone is not acceptance. On failure or cancellation, clean the original resources; retain the exact owner and cleanup action if cleanup fails. Forget does not cancel existing Work. Credentials are limited to the explicitly selected Codex API binding; no home or Docker-socket mounts.
`

func (s *Server) handleSDKWorkDocker(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		ClientRef        string   `json:"clientRef"`
		ExpectedRevision int      `json:"expectedRevision"`
		Capability       string   `json:"capability"`
		Repository       string   `json:"repository"`
		Revision         string   `json:"revision"`
		Outputs          []string `json:"outputs"`
		Model            string   `json:"model"`
		Verification     string   `json:"verification"`
		Evidence         []string `json:"evidence"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || req.ClientRef == "" || len(req.ClientRef) > 200 {
		http.Error(w, "Choose a Docker action", 400)
		return
	}
	h := s.sdkChats
	h.mu.Lock()
	item, err := h.resolveWorkReferenceLocked(r.PathValue("id"))
	if err != nil || item == nil {
		h.mu.Unlock()
		http.Error(w, "Unknown Work", 404)
		return
	}
	actor := h.requestWorkActorLocked(r)
	if actor.Kind != "human" && (actor.Kind != "chat" || actor.SessionID != item.OwnerSessionID) {
		h.mu.Unlock()
		http.Error(w, "Work owner required", 403)
		return
	}
	if !dockerWork(item) {
		h.mu.Unlock()
		http.Error(w, "Choose Docker for this Work", 409)
		return
	}
	config, err := h.dockerConfigLocked(item.Execution)
	if err != nil {
		h.mu.Unlock()
		http.Error(w, err.Error(), 409)
		return
	}
	id := item.ID
	root := filepath.Join(h.dir, "docker", id)
	_, retainedErr := dockersandbox.Read(root)
	if req.Capability == "submit" && retainedErr != nil && item.DockerRun == nil && (item.Revision != req.ExpectedRevision || item.Readiness != "ready" || item.GoalFiledRevision != item.GoalRevision || item.HeldByHuman || item.Status == "done" || item.Status == "cancelled") {
		h.mu.Unlock()
		http.Error(w, "Work changed; refresh", 409)
		return
	}
	selectedHarness := item.Harness
	if selectedHarness == "" {
		selectedHarness = s.workDefaultHarness()
	}
	model := req.Model
	effort := ""
	if item.Dispatch != nil && item.Dispatch.Configuration != nil {
		selectedHarness = item.Dispatch.Configuration.Harness
		model = item.Dispatch.Configuration.Model
		effort = item.Dispatch.Configuration.Effort
	}
	// An admitted run already pinned Codex. Later coordinator/default changes
	// cannot prevent observation, return or cleanup of that original native run.
	if selectedHarness != "codex" && item.DockerRun == nil {
		h.mu.Unlock()
		http.Error(w, "Native Docker goals require Codex", 422)
		return
	}
	request := dockersandbox.Request{OperationID: fmt.Sprintf("chiso-work-%s-goal-%d", item.ID, item.GoalRevision), Owner: "Work " + item.ID, Config: config, Goal: item.GoalCondition, Repository: req.Repository, Revision: req.Revision, Outputs: req.Outputs, Model: model, Effort: effort}
	if req.Capability == "submit" {
		source, sourceErr := filepath.EvalSymlinks(req.Repository)
		allowed := false
		for _, projectID := range h.workProjectIDsLocked(item) {
			if project := h.projects[projectID]; project != nil {
				path, e := filepath.EvalSymlinks(project.Path)
				if e == nil && sourceErr == nil && path == source {
					allowed = true
				}
			}
		}
		if !allowed {
			h.mu.Unlock()
			http.Error(w, "Choose this project’s source repository", 403)
			return
		}
		request.Repository = source
		if err = request.Validate(); err != nil {
			h.mu.Unlock()
			http.Error(w, err.Error(), 400)
			return
		}
		if item.DockerRun != nil && !reflect.DeepEqual(item.DockerRun.Request, request) {
			h.mu.Unlock()
			http.Error(w, "Original Docker request is immutable", 409)
			return
		}
		if item.DockerRun == nil {
			reserved := *item
			reserved.DockerRun = &dockersandbox.Run{Request: request, Phase: "preparing", RetainedOwner: request.Owner, CleanupAction: "Inspect the original Docker run"}
			reserved.Revision++
			reserved.UpdatedAt = time.Now().UTC()
			if err = h.saveWorkLocked(&reserved); err != nil {
				h.mu.Unlock()
				http.Error(w, "Could not reserve Docker scope", 500)
				return
			}
		}
	}
	goalRevision := item.GoalRevision
	requestConnectionID := item.Execution.ConnectionID
	original := dockersandbox.Run{Request: request, Phase: "preparing", RetainedOwner: request.Owner, CleanupAction: "Inspect the original Docker run"}
	if item.DockerRun != nil {
		original = *item.DockerRun
	}
	h.mu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	var run dockersandbox.Run
	if req.Capability == "cancel" {
		if err = dockersandbox.RequestCancel(root); err != nil {
			http.Error(w, "Could not record cancellation", 500)
			return
		}
	}
	switch req.Capability {
	case "submit":
		// Reuse original admission without requiring or re-reading credentials.
		if prior, e := dockersandbox.Read(root); e == nil {
			run = prior
			if prior.Request.Goal != request.Goal || prior.Request.Repository != request.Repository || prior.Request.Revision != request.Revision || strings.Join(prior.Request.Outputs, "\x00") != strings.Join(request.Outputs, "\x00") || prior.Request.Model != request.Model {
				err = fmt.Errorf("Original Docker request is immutable")
			}
		} else if original.Digest != "" {
			run = original
			run.Phase = "uncertain"
			run.Cleaned = false
			run.RetainedOwner = original.Request.Owner
			run.CleanupAction = "Restore and inspect the original Docker receipt"
			err = fmt.Errorf("Original Docker receipt unavailable")
		} else {
			key, e := h.dockerCredential(requestConnectionID)
			if e != nil {
				err = e
			} else {
				run, err = dockersandbox.Submit(ctx, root, request, key)
			}
		}
	case "observe":
		run, err = dockersandbox.Observe(ctx, root)
	case "receive":
		run, err = dockersandbox.Receive(ctx, root)
	case "cleanup":
		if original.Digest == "" {
			run, err = dockersandbox.CleanupPreparation(ctx, root, original.Request, false)
		} else {
			run, err = dockersandbox.Cleanup(ctx, root, false)
		}
	case "cancel":
		if original.Digest == "" {
			run, err = dockersandbox.CleanupPreparation(ctx, root, original.Request, true)
		} else {
			run, err = dockersandbox.Cleanup(ctx, root, true)
		}
	case "verify":
		if len(req.Evidence) == 0 || strings.TrimSpace(req.Verification) == "" || len(req.Verification) > 4096 {
			err = fmt.Errorf("Record independent verification and evidence")
		} else {
			run, err = dockersandbox.Verify(root, req.Verification)
		}
	default:
		err = fmt.Errorf("Choose a supported Docker action")
	}
	// Keep partial/uncertain durable results visible even on client failure.
	if run.Digest == "" {
		run, _ = dockersandbox.Read(root)
	}
	// Cancellation can race preparation. Its durable marker prevents native
	// start; if admission already crossed that boundary, stop the same container.
	h.mu.Lock()
	cancelled := h.workItems[id] != nil && h.workItems[id].Status == "cancelled" || dockersandbox.CancelRequested(root)
	h.mu.Unlock()
	if cancelled && run.Digest != "" && !run.Cleaned {
		_ = dockersandbox.RequestCancel(root)
		cleanupCtx, stop := context.WithTimeout(context.Background(), 30*time.Second)
		cleaned, cleanupErr := dockersandbox.Cleanup(cleanupCtx, root, true)
		if cleaned.Digest != "" {
			run = cleaned
		}
		err = cleanupErr
		stop()
	}
	responseStatus := 200
	if errors.Is(err, dockersandbox.ErrInProgress) && (req.Capability == "observe" || req.Capability == "cancel") {
		if run.Digest == "" {
			run = original
		}
		if dockersandbox.CancelRequested(root) {
			run.Phase = "cancelling"
			responseStatus = 202
		}
		err = nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	current := h.workItems[id]
	if current != nil && current.GoalRevision == goalRevision && (run.Digest != "" || current.DockerRun != nil && err != nil && req.Capability == "submit") {
		if run.Digest == "" {
			run = *current.DockerRun
			run.Phase = "failed"
			if errors.Is(err, dockersandbox.ErrInProgress) {
				run.Phase = "preparing"
			}
			run.Reason = err.Error()
			run.Cleaned = false
			run.RetainedOwner = run.Request.Owner
			run.CleanupAction = "Inspect the original Docker admission"
		}
		copy := *current
		copy.DockerRun = &run
		copy.Revision++
		copy.UpdatedAt = time.Now().UTC()
		if req.Capability == "verify" && err == nil {
			copy.Updates = append(copy.Updates, sdkWorkUpdate{ID: sdkID(), ClientRef: req.ClientRef, At: copy.UpdatedAt, Actor: actor, Summary: "Docker return independently verified", Text: req.Verification, Evidence: req.Evidence})
		}
		if saveErr := h.saveWorkLocked(&copy); saveErr != nil {
			http.Error(w, "Could not record Docker observation", 500)
			return
		}
	}
	if err != nil {
		writeSDKJSON(w, 409, map[string]any{"error": err.Error(), "run": run})
		return
	}
	writeSDKJSON(w, responseStatus, run)
}
