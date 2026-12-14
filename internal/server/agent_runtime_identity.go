package server

// Runtime compatibility is deliberately independent of library readiness.
// In particular a token refresh or a write to the user's login keychain is
// not an executable update. These values stay in memory; diagnostics name
// changed components and never print paths, configuration, or credentials.
import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"syscall"

	"github.com/BurntSushi/toml"
)

type sdkRuntimeIdentity struct {
	Executable, Configuration, Credentials string
	Known, SessionBound                    bool
}

// Returned only before dispatch to a native runtime, so the browser can retain
// its draft without confusing an admission refusal with uncertain delivery.
type runtimeAdmissionError struct{ message string }

func (e *runtimeAdmissionError) Error() string { return e.message }

func runtimeAdmissionRefused(message string) error { return &runtimeAdmissionError{message: message} }

var runtimeIdentityKey = func() []byte {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		panic(err)
	}
	return key
}()

func runtimeIdentityDigest(value any) string {
	data, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	h := hmac.New(sha256.New, runtimeIdentityKey)
	h.Write(data)
	return hex.EncodeToString(h.Sum(nil))
}

func (before sdkRuntimeIdentity) changes(after sdkRuntimeIdentity) string {
	var reasons []string
	if before.Executable != after.Executable {
		reasons = append(reasons, "executable")
	}
	if before.Configuration != after.Configuration {
		reasons = append(reasons, "settings")
	}
	if before.Credentials != after.Credentials {
		reasons = append(reasons, "credentials")
	}
	return strings.Join(reasons, ",")
}

// Codex installs settings on native threads; ordinary defaults/catalog changes
// do not invalidate resident threads or require restarting their shared bridge.
// Its credential identity also includes the canonical state-root object. Other
// harnesses retain their existing configuration compatibility checks.
func (before sdkRuntimeIdentity) canDefer(after sdkRuntimeIdentity) bool {
	return before.Known && after.Known && before.Credentials == after.Credentials &&
		(before.Configuration == after.Configuration || before.SessionBound && after.SessionBound)
}

var errRuntimeConfigChanging = errors.New("configuration changing")

func runtimeConfigValue(path string) (any, error) {
	for attempt := 0; ; attempt++ {
		value, err := runtimeConfigValueOnce(path)
		if !errors.Is(err, errRuntimeConfigChanging) || attempt == 2 {
			return value, err
		}
	}
}

func runtimeConfigValueOnce(path string) (any, error) {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return "absent", nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		// Legacy providers declare directories rather than individual files.
		return fmt.Sprintf("directory:%v:%d:%d", info.Mode(), info.ModTime().UnixNano(), libraryFileID(info)), nil
	}
	const limit = 4 << 20
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(data) > limit {
		return nil, errors.New("configuration unavailable")
	}
	after, err := os.Stat(path)
	if err != nil || !os.SameFile(info, after) || info.Size() != after.Size() || info.ModTime() != after.ModTime() {
		return nil, errRuntimeConfigChanging
	}
	var value any
	switch filepath.Ext(path) {
	case ".json":
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.UseNumber()
		err = decoder.Decode(&value)
		if err == nil {
			var extra any
			if decoder.Decode(&extra) != io.EOF {
				err = errors.New("configuration changing")
			}
		}
		// OpenCode accepts JSONC even under the .json extension. Preserve
		// unfamiliar native syntax conservatively instead of rejecting it.
		if err != nil && filepath.Base(path) == "opencode.json" {
			value, err = string(data), nil
		}
	case ".toml":
		var settings map[string]any
		_, err = toml.Decode(string(data), &settings)
		value = settings
	default:
		value = string(data)
	}
	return value, err
}

// Preserve account/workspace and login ownership, not rotating OAuth tokens.
// Unrecognised credentials remain conservative: their complete semantic value
// is compared using a process-keyed digest. No credential hash is logged.
func runtimeCodexAccount(value any) any {
	auth, ok := value.(map[string]any)
	if !ok {
		return value
	}
	tokens, ok := auth["tokens"].(map[string]any)
	if !ok {
		return value
	}
	idToken, _ := tokens["id_token"].(string)
	parts := strings.Split(idToken, ".")
	if len(parts) != 3 {
		return value
	}
	data, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return value
	}
	var claims map[string]any
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if decoder.Decode(&claims) != nil {
		return value
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		return value
	}
	principal, _ := claims["sub"].(string)
	account, _ := tokens["account_id"].(string)
	if details, ok := claims["https://api.openai.com/auth"].(map[string]any); ok {
		if principal == "" {
			principal, _ = details["chatgpt_user_id"].(string)
		}
		if account == "" {
			account, _ = details["chatgpt_account_id"].(string)
		}
	}
	if principal == "" || account == "" {
		return value
	}
	// Claims besides timing/nonce fields retain role, organisation and audience
	// boundaries even when a provider rotates the token for the same subject.
	for _, name := range []string{"exp", "iat", "nbf", "jti", "nonce", "auth_time", "at_hash"} {
		delete(claims, name)
	}
	tokens["id_token"] = claims
	delete(tokens, "access_token")
	delete(tokens, "refresh_token")
	delete(auth, "last_refresh")
	return auth
}

// Only recognized effective native OAuth claims can establish a stable
// authorization boundary. Opaque or incomplete bearer observations are refused.
func runtimeNativeAuthorization(token, account string) (map[string]any, error) {
	value := runtimeCodexAccount(map[string]any{"tokens": map[string]any{"id_token": token, "account_id": account}})
	auth, _ := value.(map[string]any)
	tokens, _ := auth["tokens"].(map[string]any)
	claims, ok := tokens["id_token"].(map[string]any)
	if !ok {
		return nil, errors.New("native authorization claims unavailable")
	}
	issuer, _ := claims["iss"].(string)
	if issuer == "" {
		return nil, errors.New("native authorization issuer unavailable")
	}
	set := func(value any) ([]string, bool) {
		var values []string
		switch data := value.(type) {
		case string:
			values = strings.Fields(data)
		case []any:
			for _, item := range data {
				text, valid := item.(string)
				if !valid || text == "" {
					return nil, false
				}
				values = append(values, text)
			}
		default:
			return nil, false
		}
		if len(values) == 0 {
			return nil, false
		}
		sort.Strings(values)
		result := values[:0]
		for _, text := range values {
			if len(result) == 0 || result[len(result)-1] != text {
				result = append(result, text)
			}
		}
		return result, true
	}
	audience, valid := set(claims["aud"])
	if !valid {
		return nil, errors.New("native authorization audience unavailable")
	}
	claims["aud"] = audience
	for _, name := range []string{"scope", "scp", "roles", "groups"} {
		if current, present := claims[name]; present {
			if values, recognized := set(current); recognized {
				claims[name] = values
			}
		}
	}
	return claims, nil
}

func sdkRuntimeConfigIdentity(ctx context.Context, harness string, freshNative bool) (configuration, credentials string, err error) {
	if harness == "codex" {
		var scope *nativeAuthInspectionScope
		ctx, scope = nativeAuthInspectionScopeFor(ctx)
		// Register first so this runs after all deferred root/settings rechecks.
		// A failed policy read must invalidate earlier inputs awaiting dispatch,
		// even when native inspection was never reached.
		defer func() {
			// A reused negative sample keeps its original fence and backoff.
			// Deferred source failures overwrite it and still publish below.
			if err != nil && !errors.Is(err, errNativeAuthCachedUnavailable) {
				publishNativeAuthUnavailable(ctx, scope.sequence, "", "")
			}
		}()
	}
	d, ok := libraryDefinition(harness)
	if !ok {
		return runtimeIdentityDigest(nil), runtimeIdentityDigest(nil), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", "", err
	}
	settings, accounts := map[string]any{}, map[string]any{}
	var credentialPaths []string
	if harness == "codex" {
		root := os.Getenv("CODEX_HOME")
		if root == "" {
			root = filepath.Join(home, ".codex")
		}
		root, err = filepath.Abs(root)
		if err != nil {
			return "", "", err
		}
		requestedRoot := root
		resolved, resolveErr := filepath.EvalSymlinks(root)
		if resolveErr == nil {
			root = resolved
		} else if !errors.Is(resolveErr, os.ErrNotExist) {
			return "", "", resolveErr
		}
		settings["state-root"] = root
		rootInfo, statErr := os.Stat(root)
		if statErr == nil {
			object, ok := rootInfo.Sys().(*syscall.Stat_t)
			if !ok || !rootInfo.IsDir() {
				return "", "", errors.New("state root unavailable")
			}
			// Directory timestamps change during ordinary native work.
			settings["state-root-object"] = []uint64{uint64(object.Dev), uint64(object.Ino)} //nolint:unconvert // Darwin and Linux widths differ.
		} else if errors.Is(statErr, os.ErrNotExist) {
			settings["state-root-object"] = "absent"
		} else {
			return "", "", statErr
		}
		// A native inspection can outlive a root swap. Publish neither its
		// credentials nor its launch facts across that boundary.
		defer func() {
			latestRoot, resolveErr := filepath.EvalSymlinks(requestedRoot)
			latest, latestErr := os.Stat(requestedRoot)
			if rootInfo == nil && errors.Is(latestErr, os.ErrNotExist) && errors.Is(resolveErr, os.ErrNotExist) {
				return
			}
			if resolveErr != nil || latestRoot != root || latestErr != nil || rootInfo == nil || !os.SameFile(rootInfo, latest) {
				configuration, credentials, err = "", "", errRuntimeConfigChanging
			}
		}()
	}
	configDigests := make(map[string]string)
	for _, path := range libraryConfigPaths(d) {
		// A shared keychain is a readiness hint, never a launch identity.
		if path == "Library/Keychains/login.keychain-db" {
			continue
		}
		if !filepath.IsAbs(path) {
			path = filepath.Join(home, path)
		}
		name := filepath.Base(path)
		if name == "auth.json" || name == ".credentials.json" || path == unifiedTokenFile() {
			credentialPaths = append(credentialPaths, path)
			continue
		}
		value, readErr := runtimeConfigValue(path)
		if readErr != nil {
			return "", "", readErr
		}
		settings[path] = value
		configDigests[path] = runtimeIdentityDigest(value)
	}
	// Native I/O may outlive a settings rewrite. Recheck semantic contents,
	// allowing ordinary formatting/timestamp churn but never an old policy.
	defer func() {
		if ctx.Err() != nil {
			configuration, credentials, err = "", "", ctx.Err()
			return
		}
		for path, before := range configDigests {
			latest, readErr := runtimeConfigValue(path)
			if readErr != nil || runtimeIdentityDigest(latest) != before {
				configuration, credentials, err = "", "", errRuntimeConfigChanging
				return
			}
		}
	}()
	// Ownership follows the installed native state root, independently of
	// ordinary settings/catalog freshness. Keep it in the account fence so
	// continuing an established session can never cross a root replacement.
	if harness == "codex" {
		accounts["state-root"] = settings["state-root"]
		accounts["state-root-object"] = settings["state-root-object"]
	}
	configuration = runtimeIdentityDigest(settings)
	nativeAccount, err := sdkRuntimeNativeAuthIdentity(ctx, harness, settings, freshNative)
	if err != nil {
		return configuration, "", err
	}
	if nativeAccount != "" {
		accounts["native-credential-store"] = nativeAccount
	} else {
		if harness == "claude" && runtime.GOOS == "darwin" {
			// Claude has no qualified native credential-principal inspection.
			// Retain its existing security fence until that contract is available.
			path := filepath.Join(home, "Library/Keychains/login.keychain-db")
			if info, statErr := os.Stat(path); statErr == nil {
				accounts["claude-keychain-fence"] = []any{info.Mode().String(), info.Size(), info.ModTime().UnixNano(), libraryFileID(info)}
			} else if errors.Is(statErr, os.ErrNotExist) {
				accounts["claude-keychain-fence"] = "absent"
			} else {
				return "", "", statErr
			}
		}
		for _, path := range credentialPaths {
			value, readErr := runtimeConfigValue(path)
			if readErr != nil {
				return "", "", readErr
			}
			if harness == "codex" {
				value = runtimeCodexAccount(value)
			}
			accounts[path] = value
		}
	}
	configuration, credentials = runtimeIdentityDigest(settings), runtimeIdentityDigest(accounts)
	if configuration == "" || credentials == "" {
		return "", "", errors.New("configuration unavailable")
	}
	return configuration, credentials, nil
}
