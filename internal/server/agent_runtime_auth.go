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
	key, authority, identity string
	sequence                 uint64
	unavailable              bool
	retryAt                  time.Time
}

var nativeAuthIdentityCache struct {
	sync.Mutex
	entries map[string]nativeAuthIdentityObservation
	next    uint64
}

// Publication and the bounded dispatch write share a fence. Native inspection
// and receipt waiting never hold it, and accepted controls do not acquire it.
var nativeAuthDispatchFence sync.RWMutex

type nativeAuthWitnessKey struct{}
type nativeAuthWitness struct {
	sync.Mutex
	required            bool
	sequence            uint64
	authority, identity string
}

func withNativeAuthWitness(ctx context.Context, required bool) context.Context {
	if _, exists := ctx.Value(nativeAuthWitnessKey{}).(*nativeAuthWitness); exists {
		return ctx
	}
	return context.WithValue(ctx, nativeAuthWitnessKey{}, &nativeAuthWitness{required: required})
}

func validateNativeAuthWitness(ctx context.Context) error {
	witness, exists := ctx.Value(nativeAuthWitnessKey{}).(*nativeAuthWitness)
	if !exists {
		return nil
	}
	witness.Lock()
	sequence, authority, identity, required := witness.sequence, witness.authority, witness.identity, witness.required
	witness.Unlock()
	if sequence == 0 {
		if required {
			return runtimeAdmissionRefused("Agent settings unavailable")
		}
		return nil
	}
	nativeAuthIdentityCache.Lock()
	current := nativeAuthIdentityCache.entries["codex"]
	nativeAuthIdentityCache.Unlock()
	if current.unavailable || current.sequence < sequence {
		return runtimeAdmissionRefused("Agent settings unavailable")
	}
	if current.authority != authority || current.identity != identity {
		return runtimeAdmissionRefused("Agent settings changed; refresh when idle")
	}
	return nil
}

// Each full configuration inspection owns its scope. A native retry advances
// the same scope so deferred root/settings failures fence its latest sample.
type nativeAuthInspectionScopeKey struct{}
type nativeAuthInspectionScope struct{ sequence uint64 }

func nativeAuthInspectionScopeFor(ctx context.Context) (context.Context, *nativeAuthInspectionScope) {
	if scope, ok := ctx.Value(nativeAuthInspectionScopeKey{}).(*nativeAuthInspectionScope); ok {
		return ctx, scope
	}
	scope := &nativeAuthInspectionScope{}
	ctx = context.WithValue(ctx, nativeAuthInspectionScopeKey{}, scope)
	reserveNativeAuthObservation(ctx)
	return ctx, scope
}

func reserveNativeAuthObservation(ctx context.Context) uint64 {
	nativeAuthIdentityCache.Lock()
	nativeAuthIdentityCache.next++
	sequence := nativeAuthIdentityCache.next
	nativeAuthIdentityCache.Unlock()
	if scope, ok := ctx.Value(nativeAuthInspectionScopeKey{}).(*nativeAuthInspectionScope); ok {
		scope.sequence = sequence
	}
	return sequence
}

func publishNativeAuthUnavailable(ctx context.Context, sequence uint64, key, authority string) {
	nativeAuthDispatchFence.Lock()
	defer nativeAuthDispatchFence.Unlock()
	nativeAuthIdentityCache.Lock()
	defer nativeAuthIdentityCache.Unlock()
	current := nativeAuthIdentityCache.entries["codex"]
	if current.sequence > sequence || current.sequence == sequence && current.unavailable {
		// Preserve a native failure's hint/backoff when the outer scope also fails.
		return
	}
	if nativeAuthIdentityCache.entries == nil {
		nativeAuthIdentityCache.entries = make(map[string]nativeAuthIdentityObservation)
	}
	retryAt := time.Now().Add(30 * time.Second)
	if ctx.Err() != nil {
		retryAt = time.Now()
	}
	nativeAuthIdentityCache.entries["codex"] = nativeAuthIdentityObservation{key: key, authority: authority, sequence: sequence, unavailable: true, retryAt: retryAt}
}

type nativeAuthTargetKey struct{}
type nativeAuthOperationKey struct{}

var errNativeBearerUnavailable = errors.New("native bearer export unavailable")

// Reusing a negative readiness sample supplies no new authority observation.
var errNativeAuthCachedUnavailable = errors.New("credential identity unavailable")

func nativeAuthTarget(ctx context.Context, cwd string) context.Context {
	return context.WithValue(ctx, nativeAuthTargetKey{}, cwd)
}

func sdkRuntimeNativeAuthIdentity(parent context.Context, harness string, settings map[string]any, fresh bool) (string, error) {
	return sdkRuntimeNativeAuthObservation(parent, harness, settings, fresh, 2, time.Now().Add(6*time.Second))
}

func sdkRuntimeNativeAuthObservation(parent context.Context, harness string, settings map[string]any, fresh bool, retries int, deadline time.Time) (string, error) {
	if harness != "codex" {
		return "", nil
	}
	sequence := reserveNativeAuthObservation(parent)
	var key, authority string
	unavailable := func() { publishNativeAuthUnavailable(parent, sequence, key, authority) }
	// Managed requirements and native launch settings can override the raw
	// user credential-store setting. Native authority must select the account
	// even when the user file says file or leaves the setting absent.
	path := sdkRuntimeExecutablePath(harness)
	info, err := os.Stat(path)
	if err != nil {
		unavailable()
		return "", errors.New("credential identity unavailable")
	}
	// The witness fences native account/root authority, not mutable defaults.
	// Full settings remain in the observation cache key and new-work identity.
	authority = runtimeIdentityDigest([]any{settings["state-root"], settings["state-root-object"], path, info.Size(), info.ModTime().UnixNano(), libraryFileID(info)})
	d, _ := libraryDefinition(harness)
	hint, uncertainty := libraryConfigFacts(d)
	if uncertainty != "" {
		unavailable()
		return "", errors.New("credential identity unavailable")
	}
	key = runtimeIdentityDigest([]any{settings, hint, path, info.Size(), info.ModTime().UnixNano(), libraryFileID(info)})
	if key == "" || parent.Err() != nil {
		unavailable()
		return "", errors.New("credential identity unavailable")
	}
	nativeAuthIdentityCache.Lock()
	previous := nativeAuthIdentityCache.entries[harness]
	if !fresh && previous.key == key && (!previous.unavailable || time.Now().Before(previous.retryAt)) {
		nativeAuthIdentityCache.Unlock()
		if previous.unavailable {
			return "", errNativeAuthCachedUnavailable
		}
		return previous.identity, nil
	}
	nativeAuthIdentityCache.Unlock()
	// Native I/O is independent for each admission and respects its caller.
	// An older in-flight observation cannot replace a newer publication.
	readCtx, cancel := context.WithDeadline(parent, deadline)
	identity, err := readNativeCodexAuthIdentity(readCtx, path)
	cancel()
	if parent.Err() != nil {
		err = parent.Err()
	} else if _, statErr := os.Stat(path); statErr != nil {
		err = errors.New("credential identity unavailable")
	} else if _, uncertainty := libraryConfigFacts(d); uncertainty != "" {
		// Metadata-only churn is harmless; inability to inspect the source
		// cannot be hidden by an earlier native response.
		err = errors.New("credential identity unavailable")
	}
	nativeAuthDispatchFence.Lock()
	nativeAuthIdentityCache.Lock()
	current := nativeAuthIdentityCache.entries[harness]
	if current.sequence > sequence && (current.unavailable || current.identity != identity || current.authority != authority) {
		nativeAuthIdentityCache.Unlock()
		nativeAuthDispatchFence.Unlock()
		// A superseded sample cannot authorize input. A fresh read may
		// recover within the caller's bounded lifetime, without retrying input.
		if fresh && retries > 0 && parent.Err() == nil && time.Now().Before(deadline) && current.authority == authority {
			return sdkRuntimeNativeAuthObservation(parent, harness, settings, true, retries-1, deadline)
		}
		return "", errors.New("credential observation superseded")
	}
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
			nativeAuthIdentityCache.entries[harness] = nativeAuthIdentityObservation{key: key, authority: authority, sequence: sequence, unavailable: true, retryAt: retryAt}
		} else {
			nativeAuthIdentityCache.entries[harness] = nativeAuthIdentityObservation{key: key, authority: authority, identity: identity, sequence: sequence}
		}
	}
	nativeAuthIdentityCache.Unlock()
	nativeAuthDispatchFence.Unlock()
	if err != nil {
		if fresh && retries > 0 && parent.Err() == nil && time.Now().Before(deadline) && errors.Is(err, errNativeBearerUnavailable) {
			// An incomplete export is a readiness observation, not permission
			// to reuse old claims. Only a new complete native read can recover.
			return sdkRuntimeNativeAuthObservation(parent, harness, settings, true, retries-1, deadline)
		}
		return "", errors.New("credential identity unavailable")
	}
	if fresh {
		if witness, exists := parent.Value(nativeAuthWitnessKey{}).(*nativeAuthWitness); exists {
			witness.Lock()
			witness.sequence, witness.authority, witness.identity = sequence, authority, identity
			witness.Unlock()
		}
	}
	return identity, nil
}

func readNativeCodexAuthIdentity(parent context.Context, path string) (string, error) {
	return readNativeCodexAuthIdentityForProvider(parent, path, false, false)
}

func readNativeCodexAuthIdentityForProvider(parent context.Context, path string, accountOnly, allowOmitted bool) (string, error) {
	started := time.Now()
	phase := "start"
	ctx, cancel := context.WithTimeout(parent, 6*time.Second)
	defer cancel()
	args := []string{"app-server", "--stdio"}
	if accountOnly {
		// Legacy status uses non-project provider settings. Query the actual
		// credential store independently, with model transport disabled: port
		// zero cannot host a listener. These overrides affect only this probe.
		args = append(args, "-c", `model_provider="chiso-auth-inspection"`, "-c", `model_providers.chiso-auth-inspection={name="Chiso credential inspection",base_url="http://127.0.0.1:0",wire_api="responses",requires_openai_auth=true}`)
	}
	cmd := exec.CommandContext(ctx, path, args...)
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
			if errors.Is(parent.Err(), context.Canceled) {
				outcome = "caller-canceled"
			} else if ctx.Err() != nil {
				outcome = "deadline"
			}
			log.Printf("sdk_auth_inspection harness=codex phase=%s outcome=%s detail=%s token_present=%t elapsed_ms=%d", phase, outcome, failure, tokenPresent, time.Since(started).Milliseconds())
		}
	}()
	version := "1"
	if _, targeted := parent.Value(nativeAuthTargetKey{}).(string); targeted {
		version = "1-admission"
		if operation, _ := parent.Value(nativeAuthOperationKey{}).(string); operation == "send" || operation == "start" || operation == "resume" {
			version = "1-admission-" + operation
		}
	}
	if _, err := request("initialize", map[string]any{"clientInfo": map[string]string{"name": "chiso-auth-inspection", "version": version}, "capabilities": map[string]bool{"experimentalApi": true}}); err != nil {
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
	noAuthTarget := func() bool {
		if accountOnly {
			return allowOmitted
		}
		cwd, targeted := parent.Value(nativeAuthTargetKey{}).(string)
		if !targeted {
			return !*status.RequiresOpenAIAuth
		}
		if cwd == "" {
			return false
		}
		rawConfig, err := request("config/read", map[string]any{"cwd": cwd, "includeLayers": false})
		if err != nil {
			return false
		}
		var effective struct {
			Config struct {
				Provider  string `json:"model_provider"`
				Providers map[string]struct {
					RequiresAuth *bool `json:"requires_openai_auth"`
				} `json:"model_providers"`
			} `json:"config"`
		}
		if json.Unmarshal(rawConfig, &effective) != nil {
			return false
		}
		provider, exists := effective.Config.Providers[effective.Config.Provider]
		return exists && provider.RequiresAuth != nil && !*provider.RequiresAuth
	}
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
			if status.AuthMethod == "chatgpt" && status.AuthToken == "" {
				failure = "missing-export"
				return nil, errNativeBearerUnavailable
			}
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
		if accountOnly {
			return "", errors.New("native credential authority unavailable")
		}
		identity, err := readNativeCodexAuthIdentityForProvider(ctx, path, true, noAuthTarget())
		if err == nil && identity == runtimeIdentityDigest("native-no-account-for-no-auth-route") && !noAuthTarget() {
			return "", errors.New("native target authority changed")
		}
		completed = err == nil
		return identity, err
	}
	if status.AuthMethod == "" && status.AuthToken == "" {
		if noAuthTarget() {
			completed = true
			return runtimeIdentityDigest("native-no-account-for-no-auth-route"), nil
		}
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
