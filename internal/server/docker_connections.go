package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/dockersandbox"
)

type dockerConnectionAdapter struct{}

func (dockerConnectionAdapter) Descriptor() ExecutionProvider {
	return ExecutionProvider{ID: "docker", Name: "Docker", Setup: []string{"configure"}, Capabilities: []string{"native-goal", "submit", "observe", "receive", "cancel", "cleanup", "verify"}}
}
func (dockerConnectionAdapter) Import(context.Context, *sdkChatHost) error {
	return fmt.Errorf("Configure a Docker sandbox")
}
func (dockerConnectionAdapter) Check(ctx context.Context, h *sdkChatHost, row executionConnection) (bool, error) {
	if row.Docker == nil {
		return false, fmt.Errorf("Configure a worker image")
	}
	if _, err := h.dockerCredential(row.ID); err != nil {
		return false, err
	}
	err := row.Docker.Check(ctx)
	return err == nil, err
}

// Configuration creates an immutable binding. Edited controls create another
// saved identity; existing Work continues using the originally selected one.
func (s *Server) handleDockerConnection(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Name       string `json:"name"`
		Context    string `json:"context"`
		Image      string `json:"image"`
		Network    string `json:"network"`
		Credential string `json:"credential"`
		MemoryMB   int    `json:"memoryMB"`
		CPUs       int    `json:"cpus"`
		PIDs       int    `json:"pids"`
		Seconds    int    `json:"seconds"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&req) != nil || strings.TrimSpace(req.Name) == "" || len(req.Name) > 100 {
		http.Error(w, "Choose a sandbox name", 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	daemon, err := dockersandbox.Engine(ctx, req.Context)
	if err != nil {
		http.Error(w, err.Error(), 503)
		return
	}
	pin, err := dockersandbox.PinImage(ctx, req.Context, req.Image)
	if err != nil {
		http.Error(w, err.Error(), 503)
		return
	}
	c := dockersandbox.Config{Context: req.Context, DaemonID: daemon, Image: pin, Network: req.Network, Credential: req.Credential, MemoryMB: req.MemoryMB, CPUs: req.CPUs, PIDs: req.PIDs, Seconds: req.Seconds}
	if err = c.Validate(); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	_, credentialIdentity, err := readDockerCredential()
	if err != nil {
		http.Error(w, err.Error(), 503)
		return
	}
	h := s.sdkChats
	scope, err := h.accountScope()
	if err != nil {
		http.Error(w, "Account unavailable", 503)
		return
	}
	encoded, _ := json.Marshal(c)
	id := executionConnectionID(scope, "docker", string(encoded)+"\x00"+credentialIdentity)
	// Only a high-entropy credential identity is retained, in private binding
	// storage. A later account/key change cannot retarget already filed Work.
	if err = os.MkdirAll(h.connectionBindingDir(id), 0700); err != nil {
		http.Error(w, "Could not retain credential binding", 500)
		return
	}
	binding, _ := json.Marshal(map[string]string{"identity": credentialIdentity})
	if err = atomicfile.Write(filepath.Join(h.connectionBindingDir(id), "docker-credential.json"), binding, 0600); err != nil {
		http.Error(w, "Could not retain credential binding", 500)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	rows, err := h.readExecutionConnectionsLocked()
	if err != nil {
		http.Error(w, "Could not read connections", 500)
		return
	}
	index := slices.IndexFunc(rows, func(row executionConnection) bool { return row.ID == id && row.Scope == scope })
	if index < 0 {
		rows = append(rows, executionConnection{ID: id, Scope: scope, Provider: "docker", Name: strings.TrimSpace(req.Name), Service: req.Context, BindingIdentity: daemon, Revision: 1, Readiness: "unchecked", Docker: &c})
		index = len(rows) - 1
	} else {
		rows[index].Disconnected = false
		rows[index].Readiness = "unchecked"
		rows[index].ReadinessReason = ""
		rows[index].CheckedAt = nil
		rows[index].Revision++
	}
	if err = h.saveExecutionConnectionsLocked(rows); err != nil {
		http.Error(w, "Could not save connection", 500)
		return
	}
	writeSDKJSON(w, 201, rows[index])
}

func readDockerCredential() (string, string, error) {
	home, err := os.UserHomeDir()
	var auth struct {
		APIKey string `json:"OPENAI_API_KEY"`
	}
	var data []byte
	if err == nil {
		data, err = os.ReadFile(filepath.Join(home, ".codex", "auth.json"))
	}
	if err == nil {
		err = json.Unmarshal(data, &auth)
	}
	if err != nil || auth.APIKey == "" {
		return "", "", fmt.Errorf("Codex API credential unavailable")
	}
	return auth.APIKey, fmt.Sprintf("%x", sha256.Sum256([]byte(auth.APIKey))), nil
}
func (h *sdkChatHost) dockerCredential(connectionID string) (string, error) {
	key, identity, err := readDockerCredential()
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(filepath.Join(h.connectionBindingDir(connectionID), "docker-credential.json"))
	var binding struct {
		Identity string `json:"identity"`
	}
	if err != nil || json.Unmarshal(data, &binding) != nil || binding.Identity != identity {
		return "", fmt.Errorf("Selected Codex credential changed")
	}
	return key, nil
}

func (h *sdkChatHost) dockerConfigLocked(execution *sdkWorkExecution) (dockersandbox.Config, error) {
	var zero dockersandbox.Config
	if execution == nil || execution.Target != "docker" || execution.ConnectionID == "" {
		return zero, fmt.Errorf("Choose a Docker sandbox")
	}
	scope, err := h.accountScope()
	if err != nil {
		return zero, err
	}
	rows, err := h.readExecutionConnectionsLocked()
	if err != nil {
		return zero, err
	}
	for _, row := range rows {
		if row.ID == execution.ConnectionID && row.Scope == scope && row.Provider == "docker" && row.Service == execution.Service && row.Docker != nil {
			return *row.Docker, nil
		}
	}
	return zero, fmt.Errorf("Sandbox unavailable for this account")
}
