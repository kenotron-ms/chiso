package server

// Native Codex selects effective credential stores. Inspect its authority through
// a fresh, read-only native transport, never through a whole-keychain digest or
// a second implementation of the OS credential format. The running app-server
// intentionally caches auth, so asking that existing process is insufficient.
import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/kenotron-ms/chiso/internal/agentproc"
)

type nativeAuthIdentityObservation struct {
	key, identity string
	sequence      uint64
	unavailable   bool
	retryAt       time.Time
}

var nativeAuthIdentityCache struct {
	sync.Mutex
	entries map[string]nativeAuthIdentityObservation
	next    uint64
}

func sdkRuntimeNativeAuthIdentity(parent context.Context, harness string, settings map[string]any, fresh bool) (string, error) {
	if harness != "codex" {
		return "", nil
	}
	// Managed requirements and native launch settings can override the raw
	// user credential-store setting. Native authority must select the account
	// even when the user file says file or leaves the setting absent.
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
	if key == "" || parent.Err() != nil {
		return "", errors.New("credential identity unavailable")
	}
	nativeAuthIdentityCache.Lock()
	previous := nativeAuthIdentityCache.entries[harness]
	if !fresh && previous.key == key && (!previous.unavailable || time.Now().Before(previous.retryAt)) {
		nativeAuthIdentityCache.Unlock()
		if previous.unavailable {
			return "", errors.New("credential identity unavailable")
		}
		return previous.identity, nil
	}
	nativeAuthIdentityCache.next++
	sequence := nativeAuthIdentityCache.next
	nativeAuthIdentityCache.Unlock()
	// Native I/O is independent for each admission and respects its caller.
	// An older in-flight observation cannot replace a newer publication.
	identity, err := readNativeCodexAuthIdentity(parent, path)
	if parent.Err() != nil {
		err = parent.Err()
	}
	nativeAuthIdentityCache.Lock()
	current := nativeAuthIdentityCache.entries[harness]
	if current.sequence <= sequence {
		if nativeAuthIdentityCache.entries == nil {
			nativeAuthIdentityCache.entries = make(map[string]nativeAuthIdentityObservation)
		}
		if err != nil {
			// Retain the ordering fence even for an unavailable observation.
			retryAt := time.Now().Add(30 * time.Second)
			// A caller going away is not evidence that credentials failed.
			if parent.Err() != nil {
				retryAt = time.Now()
			}
			nativeAuthIdentityCache.entries[harness] = nativeAuthIdentityObservation{key: key, sequence: sequence, unavailable: true, retryAt: retryAt}
		} else {
			nativeAuthIdentityCache.entries[harness] = nativeAuthIdentityObservation{key: key, identity: identity, sequence: sequence}
		}
	}
	nativeAuthIdentityCache.Unlock()
	if err != nil {
		return "", errors.New("credential identity unavailable")
	}
	return identity, nil
}

func readNativeCodexAuthIdentity(parent context.Context, path string) (string, error) {
	started := time.Now()
	phase := "start"
	ctx, cancel := context.WithTimeout(parent, 6*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "app-server", "--stdio")
	cmd.Env = append(os.Environ(), sdkSidecarXDGEnv()...)
	cmd.Stderr = io.Discard // Native errors and bearer tokens are never diagnostics.
	in, err := cmd.StdinPipe()
	if err != nil {
		return "", err
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	defer out.Close()
	// A spawn-based launcher may exit while its native child retains stdout.
	// Closing our pipe ends unblocks Scan so owned-tree cleanup always runs.
	cmd.Cancel = func() error { _ = in.Close(); _ = out.Close(); return nil }
	cmd.WaitDelay = 2 * time.Second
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
		phase = method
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
	// Only fixed phase and context labels are emitted, never native errors,
	// payloads, credential values, paths or identity digests.
	completed := false
	resampled := false
	failure := "native"
	tokenPresent := false
	defer func() {
		if completed && resampled {
			log.Printf("sdk_auth_inspection harness=codex phase=authorization outcome=recovered elapsed_ms=%d", time.Since(started).Milliseconds())
		}
		if !completed {
			outcome := "unavailable"
			if parent.Err() != nil {
				outcome = "caller-canceled"
			} else if ctx.Err() != nil {
				outcome = "deadline"
			}
			log.Printf("sdk_auth_inspection harness=codex phase=%s outcome=%s detail=%s token_present=%t elapsed_ms=%d", phase, outcome, failure, tokenPresent, time.Since(started).Milliseconds())
		}
	}()
	if _, err := request("initialize", map[string]any{"clientInfo": map[string]string{"name": "chiso-auth-inspection", "version": "1"}, "capabilities": map[string]bool{"experimentalApi": true}}); err != nil {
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
	tokenPresent = status.AuthToken != ""
	authorization := func(account string) (map[string]any, error) {
		// Recheck a missing export after selected-session discovery.
		// Retry only that read, never an input or a token-refresh operation.
		if status.AuthMethod == "chatgpt" && status.AuthToken == "" {
			resampled = true
			next, readErr := request("getAuthStatus", map[string]any{"includeToken": true, "refreshToken": false})
			if readErr != nil {
				return nil, readErr
			}
			var currentStatus struct {
				AuthMethod         string `json:"authMethod"`
				AuthToken          string `json:"authToken"`
				RequiresOpenAIAuth *bool  `json:"requiresOpenaiAuth"`
			}
			if json.Unmarshal(next, &currentStatus) != nil || currentStatus.AuthMethod != status.AuthMethod || currentStatus.RequiresOpenAIAuth == nil || !*currentStatus.RequiresOpenAIAuth {
				return nil, errors.New("native credential authority unavailable")
			}
			status.AuthToken = currentStatus.AuthToken
			tokenPresent = status.AuthToken != ""
		}
		phase = "authorization"
		claims, claimErr := runtimeNativeAuthorization(status.AuthToken, account)
		if claimErr != nil {
			switch claimErr.Error() {
			case "native authorization claims unavailable":
				failure = "claims"
			case "native authorization issuer unavailable":
				failure = "issuer"
			case "native authorization audience unavailable":
				failure = "audience"
			}
		}
		return claims, claimErr
	}
	if status.RequiresOpenAIAuth != nil && !*status.RequiresOpenAIAuth {
		completed = true
		return runtimeIdentityDigest("native-provider-auth-not-required"), nil
	}
	if status.AuthMethod == "" && status.AuthToken == "" {
		return "", errors.New("native credential account unavailable")
	}
	if status.AuthMethod == "apikey" && status.AuthToken != "" {
		completed = true
		return runtimeIdentityDigest([]string{"native-api-key", status.AuthToken}), nil
	}
	// accountSession/list is the native selected-workspace contract in
	// 0.174/0.175. It reads the retained login without provider network I/O.
	if rawSessions, sessionErr := request("accountSession/list", map[string]bool{"refreshWorkspaceMetadata": false}); sessionErr == nil {
		var sessions struct {
			ActiveSessionID string `json:"activeSessionId"`
			Sessions        []struct {
				SessionID string `json:"sessionId"`
				UserID    string `json:"userId"`
				AccountID string `json:"selectedWorkspaceAccountId"`
				Active    bool   `json:"isActive"`
			} `json:"sessions"`
		}
		if json.Unmarshal(rawSessions, &sessions) == nil {
			for _, session := range sessions.Sessions {
				if session.Active && session.SessionID == sessions.ActiveSessionID && session.UserID != "" && session.AccountID != "" {
					claims, claimErr := authorization(session.AccountID)
					if claimErr != nil {
						return "", claimErr
					}
					completed = true
					return runtimeIdentityDigest([]any{status.AuthMethod, session, claims}), nil
				}
			}
		}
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
	claims, claimErr := authorization(account.WorkspaceRouting.AccountID)
	if claimErr != nil {
		return "", claimErr
	}
	completed = true
	return runtimeIdentityDigest([]any{status.AuthMethod, account, claims}), nil
}
