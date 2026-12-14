package server

// Native Codex owns non-file credential stores. Inspect those stores through
// a fresh, read-only native transport, never through a whole-keychain digest or
// a second implementation of the OS credential format. The running app-server
// intentionally caches auth, so asking that existing process is insufficient.
import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/kenotron-ms/chiso/internal/agentproc"
)

var nativeAuthIdentityCache struct {
	sync.Mutex
	key, identity string
}

func sdkRuntimeNativeAuthIdentity(harness string, settings map[string]any) (string, error) {
	if harness != "codex" {
		return "", nil
	}
	store := ""
	for _, value := range settings {
		if config, ok := value.(map[string]any); ok {
			store, _ = config["cli_auth_credentials_store"].(string)
			if store != "" {
				break
			}
		}
	}
	// Codex's default is file. Its file-based account identity is already
	// inspected without a subprocess. Ephemeral credentials have no external
	// store to inspect, and cannot be inherited by a fresh native process.
	if store == "" || store == "file" || store == "ephemeral" {
		return "", nil
	}
	if store != "auto" && store != "keyring" {
		return "", errors.New("credential identity unavailable")
	}
	path := sdkRuntimeExecutablePath(harness)
	info, err := os.Stat(path)
	if err != nil {
		return "", errors.New("credential identity unavailable")
	}
	d, _ := libraryDefinition(harness)
	hint, uncertainty := libraryConfigFacts(d)
	if uncertainty != "" {
		return "", errors.New("credential identity unavailable")
	}
	key := runtimeIdentityDigest([]any{settings, hint, path, info.Size(), info.ModTime().UnixNano(), libraryFileID(info)})
	nativeAuthIdentityCache.Lock()
	defer nativeAuthIdentityCache.Unlock()
	if nativeAuthIdentityCache.key == key {
		return nativeAuthIdentityCache.identity, nil
	}
	identity, err := readNativeCodexAuthIdentity(path)
	if err != nil {
		return "", errors.New("credential identity unavailable")
	}
	nativeAuthIdentityCache.key, nativeAuthIdentityCache.identity = key, identity
	return identity, nil
}

func readNativeCodexAuthIdentity(path string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "app-server", "--stdio")
	cmd.Env = append(os.Environ(), sdkSidecarXDGEnv()...)
	cmd.Stderr = io.Discard // Native errors and bearer tokens are never diagnostics.
	in, err := cmd.StdinPipe()
	if err != nil {
		return "", err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	agentproc.IsolateRuntime(cmd)
	if err := cmd.Start(); err != nil {
		agentproc.ForgetRuntime(cmd)
		return "", err
	}
	agentproc.RuntimeStarted(cmd)
	defer func() {
		_ = in.Close()
		_ = agentproc.KillRuntimeTree(cmd)
		_ = cmd.Wait()
		agentproc.ForgetRuntime(cmd)
	}()
	encoder := json.NewEncoder(in)
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 4096), 4<<20)
	nextID := 0
	request := func(method string, params any) (json.RawMessage, error) {
		nextID++
		if err := encoder.Encode(map[string]any{"id": nextID, "method": method, "params": params}); err != nil {
			return nil, err
		}
		for scanner.Scan() {
			var message struct {
				ID     int             `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  json.RawMessage `json:"error"`
			}
			if json.Unmarshal(scanner.Bytes(), &message) != nil || message.ID != nextID {
				continue
			}
			if len(message.Error) > 0 {
				return nil, errors.New("native credential inspection failed")
			}
			return message.Result, nil
		}
		return nil, errors.New("native credential inspection ended")
	}
	if _, err := request("initialize", map[string]any{"clientInfo": map[string]string{"name": "chiso-auth-inspection", "version": "1"}}); err != nil {
		return "", err
	}
	if err := encoder.Encode(map[string]any{"method": "initialized", "params": map[string]any{}}); err != nil {
		return "", err
	}
	raw, err := request("getAuthStatus", map[string]any{"includeToken": true, "refreshToken": false})
	if err != nil {
		return "", err
	}
	var status struct {
		AuthMethod         string `json:"authMethod"`
		AuthToken          string `json:"authToken"`
		RequiresOpenAIAuth *bool  `json:"requiresOpenaiAuth"`
	}
	if json.Unmarshal(raw, &status) != nil || status.RequiresOpenAIAuth == nil {
		return "", errors.New("native credential status unavailable")
	}
	if status.RequiresOpenAIAuth != nil && !*status.RequiresOpenAIAuth {
		return runtimeIdentityDigest("native-provider-auth-not-required"), nil
	}
	if status.AuthMethod == "" && status.AuthToken == "" {
		return "", errors.New("native credential account unavailable")
	}
	if status.AuthMethod == "apikey" && status.AuthToken != "" {
		return runtimeIdentityDigest([]string{"native-api-key", status.AuthToken}), nil
	}
	// Native account/read supplies the selected workspace as well as the user;
	// a bearer JWT alone cannot prove the currently selected workspace.
	raw, err = request("account/read", map[string]any{"refreshToken": false})
	if err != nil {
		return "", err
	}
	var account struct {
		UserID           string `json:"userId"`
		WorkspaceRouting struct {
			AccountID string `json:"chatgptAccountId"`
			Origin    string `json:"backendOrigin"`
			Override  string `json:"accountRoutingOverride"`
		} `json:"workspaceRouting"`
	}
	if json.Unmarshal(raw, &account) != nil || account.UserID == "" || account.WorkspaceRouting.AccountID == "" {
		return "", errors.New("native credential account unavailable")
	}
	return runtimeIdentityDigest(runtimeCodexAccount(map[string]any{
		"native_account": account,
		"tokens": map[string]any{
			"account_id": account.WorkspaceRouting.AccountID,
			"id_token":   status.AuthToken,
		},
	})), nil
}
