package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/secretfile"
	sdkchat "github.com/kenotron-ms/chiso/sdk-chat"
)

// Unified owns its host and token. Chiso stores only the choice of host and,
// for an existing host, a write-only token in its own instance data directory.
// The local choice discovers Unified's normal owner-only token automatically.
var unifiedLocalURL = sdkchat.UnifiedLocalURL()

type unifiedConnectionSettings struct {
	Mode       string `json:"mode"` // local or existing
	URL        string `json:"url,omitempty"`
	SessionMCP *bool  `json:"sessionMcp,omitempty"`
}

type unifiedConnectionStatus struct {
	Mode             string `json:"mode"`
	URL              string `json:"url"`
	Installed        bool   `json:"installed"`
	InstallSupported bool   `json:"installSupported"`
	TokenConfigured  bool   `json:"tokenConfigured"`
	Connected        bool   `json:"connected"`
	SessionMCP       bool   `json:"sessionMcp"`
	SessionMCPLocal  bool   `json:"sessionMcpLocal"`
	Message          string `json:"message,omitempty"`
}

var unifiedSettingsMu sync.Mutex
var unifiedInstallMu sync.Mutex

func unifiedSettingsDir() string  { return filepath.Join(sdkDataDir(), "unified") }
func unifiedSettingsFile() string { return filepath.Join(unifiedSettingsDir(), "connection.json") }
func unifiedTokenFile() string    { return filepath.Join(unifiedSettingsDir(), "control-token") }

func unifiedLocalDataDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".amplifier-unified"), nil
}

func readUnifiedSettings() (unifiedConnectionSettings, error) {
	data, err := os.ReadFile(unifiedSettingsFile())
	if errors.Is(err, os.ErrNotExist) {
		return unifiedConnectionSettings{Mode: "local"}, nil
	}
	if err != nil {
		return unifiedConnectionSettings{}, err
	}
	var settings unifiedConnectionSettings
	if err := json.Unmarshal(data, &settings); err != nil {
		return settings, err
	}
	if settings.Mode != "local" && settings.Mode != "existing" {
		return settings, errors.New("invalid Unified connection mode")
	}
	if settings.Mode == "existing" {
		var err error
		settings.URL, err = validateUnifiedURL(settings.URL)
		if err != nil {
			return settings, err
		}
	}
	return settings, nil
}

func validateUnifiedURL(value string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(value))
	if err != nil || u == nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "" && u.Path != "/" ||
		(u.Scheme != "http" && u.Scheme != "https") {
		return "", errors.New("Enter a Unified HTTP or HTTPS origin without a path, query, or credentials")
	}
	if u.Scheme == "http" && !unifiedLoopback(u) {
		return "", errors.New("Use HTTPS for a Unified host outside this computer")
	}
	return u.Scheme + "://" + u.Host, nil
}

func unifiedLoopback(address *url.URL) bool {
	return sdkchat.UnifiedLoopbackHost(address.Hostname())
}

func unifiedConnection() (unifiedEndpoint, error) {
	settings, err := readUnifiedSettings()
	if err != nil {
		return unifiedEndpoint{}, err
	}
	if settings.Mode == "local" {
		dataDir, err := unifiedLocalDataDir()
		if err != nil {
			return unifiedEndpoint{}, err
		}
		return localUnifiedEndpoint(dataDir)
	}
	return unifiedEndpoint{URL: settings.URL, TokenFile: unifiedTokenFile()}, nil
}

func unifiedConnectionAvailable(ctx context.Context) bool {
	endpoint, err := unifiedConnection()
	if err != nil {
		return false
	}
	token, err := secretfile.New(endpoint.TokenFile).Load()
	if err != nil || token == "" {
		return false
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.URL+"/api/state", nil)
	if err != nil {
		return false
	}
	request.Header.Set("Authorization", "Bearer "+token)
	client, err := endpoint.client(8 * time.Second)
	if err != nil {
		return false
	}
	defer client.CloseIdleConnections()
	response, err := client.Do(request)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode == http.StatusOK
}

func unifiedExecutable() (string, error) {
	if path, err := exec.LookPath("amplifier-unified"); err == nil {
		return path, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	path := filepath.Join(home, ".local", "bin", "amplifier-unified")
	if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0 {
		return path, nil
	}
	// Current Unified wheels expose `amplifier`. Only accept that generic
	// name when its resolved entry point belongs to the amplifier-unified uv
	// tool environment; the separately installed Amplifier CLI uses it too.
	candidates := []string{filepath.Join(home, ".local", "bin", "amplifier")}
	if candidate, err := exec.LookPath("amplifier"); err == nil {
		candidates = append(candidates, candidate)
	}
	for _, candidate := range candidates {
		target, err := filepath.EvalSymlinks(candidate)
		if err != nil || filepath.Base(filepath.Dir(filepath.Dir(target))) != "amplifier-unified" {
			continue
		}
		if info, err := os.Stat(target); err == nil && info.Mode().IsRegular() && info.Mode()&0111 != 0 {
			return candidate, nil
		}
	}
	return "", errors.New("Amplifier Unified is not installed")
}

func unifiedStatus() unifiedConnectionStatus {
	settings, err := readUnifiedSettings()
	status := unifiedConnectionStatus{Mode: settings.Mode, URL: settings.URL,
		InstallSupported: (runtime.GOOS == "linux" || runtime.GOOS == "darwin") && identity.Getenv("MUXTERM_DEV_INSTANCE") != "1"}
	if status.Mode == "" {
		status.Mode = "local"
	}
	if status.Mode == "local" {
		status.URL = unifiedLocalURL
		if endpoint, connectionErr := unifiedConnection(); connectionErr == nil {
			status.URL = endpoint.URL
		}
	}
	if address, parseErr := url.Parse(status.URL); parseErr == nil {
		status.SessionMCPLocal = unifiedLoopback(address)
	}
	status.SessionMCP = sdkchat.UnifiedSessionMCP(status.SessionMCPLocal, settings.SessionMCP)
	_, executableErr := unifiedExecutable()
	status.Installed = executableErr == nil
	if err != nil {
		status.Message = "Could not read the saved Unified connection"
		return status
	}
	endpoint, err := unifiedConnection()
	if err == nil {
		status.TokenConfigured = secretfile.New(endpoint.TokenFile).Present()
	} else {
		status.Message = err.Error()
	}
	return status
}

func writeUnifiedJSON(w http.ResponseWriter, code int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(value)
}

func (s *Server) handleUnifiedConnectionGet(w http.ResponseWriter, _ *http.Request) {
	writeUnifiedJSON(w, http.StatusOK, unifiedStatus())
}

func (s *Server) handleUnifiedConnectionPut(w http.ResponseWriter, r *http.Request) {
	if s.sdkChats != nil && s.libraryHasActiveChats("amplifier-unified") || s.agentLibrary != nil && s.libraryHasProtectedSetup("amplifier-unified") {
		http.Error(w, "Finish active Amplifier work before changing its connection", http.StatusConflict)
		return
	}
	var input struct {
		Mode       string `json:"mode"`
		URL        string `json:"url"`
		Token      string `json:"token"`
		SessionMCP *bool  `json:"sessionMcp"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&input) != nil ||
		(input.Mode != "local" && input.Mode != "existing") {
		http.Error(w, "Choose this computer or an existing Unified host", http.StatusBadRequest)
		return
	}
	settings := unifiedConnectionSettings{Mode: input.Mode}
	if input.Mode == "existing" {
		var err error
		settings.URL, err = validateUnifiedURL(input.URL)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	unifiedSettingsMu.Lock()
	defer unifiedSettingsMu.Unlock()
	previous, previousErr := readUnifiedSettings()
	sameHost := previousErr == nil && previous.Mode == settings.Mode && previous.URL == settings.URL
	if input.SessionMCP != nil {
		settings.SessionMCP = input.SessionMCP
	} else if sameHost {
		settings.SessionMCP = previous.SessionMCP
	}
	if settings.Mode == "existing" && settings.SessionMCP != nil && *settings.SessionMCP {
		address, _ := url.Parse(settings.URL) // Validated above.
		if !unifiedLoopback(address) {
			http.Error(w, "Session tools require the Unified worker and Chiso to share a network namespace. Connect to a same-host loopback Unified origin.", http.StatusBadRequest)
			return
		}
	}
	if input.Mode == "existing" && strings.TrimSpace(input.Token) == "" {
		if !sameHost || !secretfile.New(unifiedTokenFile()).Present() {
			http.Error(w, "Enter the existing host's control token", http.StatusBadRequest)
			return
		}
	}
	if input.Mode == "existing" && strings.TrimSpace(input.Token) != "" {
		if err := secretfile.New(unifiedTokenFile()).Save(input.Token); err != nil {
			http.Error(w, "Could not save the Unified token", http.StatusInternalServerError)
			return
		}
	}
	if err := os.MkdirAll(unifiedSettingsDir(), 0700); err != nil {
		http.Error(w, "Could not create Unified settings", http.StatusInternalServerError)
		return
	}
	data, _ := json.Marshal(settings)
	tmp, err := os.CreateTemp(unifiedSettingsDir(), ".connection-*")
	if err == nil {
		defer os.Remove(tmp.Name())
		err = tmp.Chmod(0600)
		if err == nil {
			_, err = tmp.Write(data)
		}
		closeErr := tmp.Close()
		if err == nil {
			err = closeErr
		}
		if err == nil {
			err = os.Rename(tmp.Name(), unifiedSettingsFile())
		}
	}
	if err != nil {
		http.Error(w, "Could not save Unified settings", http.StatusInternalServerError)
		return
	}
	if input.Mode == "local" {
		_ = secretfile.New(unifiedTokenFile()).Clear()
	}
	writeUnifiedJSON(w, http.StatusOK, unifiedStatus())
}

func (s *Server) handleUnifiedConnectionCheck(w http.ResponseWriter, r *http.Request) {
	endpoint, err := unifiedConnection()
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	token, err := secretfile.New(endpoint.TokenFile).Load()
	if err != nil || token == "" {
		http.Error(w, "Unified control token is unavailable", http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.URL+"/api/clients/attach",
		bytes.NewBufferString(`{"clientId":"chiso-connection-check","kind":"native","protocolVersion":1,"includeState":false}`))
	if err != nil {
		http.Error(w, "Invalid Unified host", http.StatusBadRequest)
		return
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Amplifier-Client", "chiso-connection-check")
	client, err := endpoint.client(8 * time.Second)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	defer client.CloseIdleConnections()
	response, err := client.Do(request)
	if err != nil {
		http.Error(w, "Could not reach Unified at the configured address", http.StatusBadGateway)
		return
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		http.Error(w, fmt.Sprintf("Unified rejected the connection (HTTP %d)", response.StatusCode), http.StatusBadGateway)
		return
	}
	var result struct {
		ProtocolVersion int    `json:"protocolVersion"`
		HostInstanceID  string `json:"hostInstanceId"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&result) != nil || result.ProtocolVersion != 1 || result.HostInstanceID == "" {
		http.Error(w, "Unified does not support the connected-client contract", http.StatusBadGateway)
		return
	}
	status := unifiedStatus()
	status.Connected = true
	writeUnifiedJSON(w, http.StatusOK, status)
}

var errUnifiedInstallUnsupported = errors.New("Install Unified from a deployed Linux or macOS Chiso instance")

func (s *Server) handleUnifiedInstall(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Minute)
	defer cancel()
	if err := installUnifiedConnection(ctx, func(cmd *exec.Cmd) error { return cmd.Run() }); err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, errUnifiedInstallUnsupported) {
			status = http.StatusBadRequest
		}
		http.Error(w, err.Error(), status)
		return
	}
	writeUnifiedJSON(w, http.StatusOK, unifiedStatus())
}

// Both the existing endpoint and the sessiond PTY adapter use this same
// installation/service lifecycle, including its dev-instance safety guard.
func installUnifiedConnection(ctx context.Context, run func(*exec.Cmd) error) error {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" || identity.Getenv("MUXTERM_DEV_INSTANCE") == "1" {
		return errUnifiedInstallUnsupported
	}
	unifiedInstallMu.Lock()
	defer unifiedInstallMu.Unlock()
	bin, err := unifiedExecutable()
	freshInstall := err != nil
	if err != nil {
		curlPath, lookupErr := exec.LookPath("curl")
		if lookupErr != nil {
			return errors.New("The curl installer is unavailable on this computer")
		}
		installer, createErr := os.CreateTemp("", "chiso-unified-install-*.sh")
		if createErr != nil {
			return errors.New("Could not prepare the Unified installer")
		}
		defer os.Remove(installer.Name())
		installerPath := installer.Name()
		if closeErr := installer.Close(); closeErr != nil {
			return errors.New("Could not prepare the Unified installer")
		}
		cmd := exec.CommandContext(ctx, curlPath, "--proto", "=https", "--tlsv1.2", "-fsSL", "https://raw.githubusercontent.com/microsoft/amplifier-unified/main/scripts/install.sh", "-o", installerPath)
		if runErr := run(cmd); runErr != nil {
			return errors.New("Could not download the official Unified installer")
		}
		cmd = exec.CommandContext(ctx, "bash", installerPath, "--no-open")
		cmd.Env = append(os.Environ(), "UV_LINK_MODE=copy")
		installErr := run(cmd)
		bin, err = unifiedExecutable()
		// The official installer installs the wheel before asking systemd to
		// start its service. The private Android guest supplies that lifecycle
		// itself. A usable installed entry point is still required, and the
		// guest supervisor must subsequently establish authenticated health.
		if installErr != nil && (!unifiedGuestSupervised || err != nil) {
			return errors.New("Could not install Amplifier Unified")
		}
		if err != nil {
			return errors.New("Unified was installed but its command was not found")
		}
	}
	return finishUnifiedInstallation(ctx, bin, freshInstall, run)
}
