// Package githubapi holds the credential and rate boundary shared by local
// GitHub discovery clients. It never persists credentials or response bodies.
package githubapi

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/identity"
)

// ValidToken rejects empty, truncated, and header-unsafe credential output.
func ValidToken(token string) bool {
	return len(token) >= 8 && len(token) <= 4096 && strings.IndexFunc(token, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) < 0
}

func CredentialKey(token string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(token))) }

// Do serializes requests per github.com account across local processes. Callers
// retain their own freshness/ETag caches. Even manual checks honor this gate.
func Do(ctx context.Context, client *http.Client, req *http.Request, account string) (*http.Response, error) {
	token := strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
	authenticated := ValidToken(token)
	if req.URL.Scheme != "https" || req.URL.Host != "api.github.com" {
		return nil, fmt.Errorf("GitHub discovery requires its trusted API origin")
	}
	if !authenticated {
		if req.Method != http.MethodGet {
			return nil, fmt.Errorf("GitHub authentication required for changes")
		}
		req.Header.Del("Authorization")
		account = "anonymous"
	}
	if account == "" {
		account = "credential:" + CredentialKey(token)
	}
	dir, err := os.UserCacheDir()
	if err != nil {
		return nil, fmt.Errorf("locate GitHub budget: %w", err)
	}
	dir = filepath.Join(identity.Directory(dir), "github-budgets")
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, CredentialKey(strings.ToLower(account))+".json")
	lock, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	// Nonblocking flock allows disconnected callers to cancel while waiting.
	for {
		err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			break
		}
		if err != syscall.EWOULDBLOCK && err != syscall.EAGAIN {
			return nil, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(25 * time.Millisecond):
		}
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	var gate struct {
		RetryAt   time.Time            `json:"retryAt"`
		Anonymous map[string]time.Time `json:"anonymous,omitempty"`
		Window    time.Time            `json:"window,omitempty"`
		Requests  int                  `json:"requests,omitempty"`
	}
	data, err := os.ReadFile(path)
	if err == nil {
		if err := json.Unmarshal(data, &gate); err != nil {
			return nil, fmt.Errorf("read GitHub budget: %w", err)
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	if time.Now().Before(gate.RetryAt) {
		return nil, fmt.Errorf("GitHub rate budget paused; retry after %s", gate.RetryAt.UTC().Format(time.RFC3339))
	}
	if !authenticated {
		now := time.Now()
		if gate.Anonymous == nil {
			gate.Anonymous = map[string]time.Time{}
		}
		key := CredentialKey(req.Method + ":" + req.URL.String())
		if last := gate.Anonymous[key]; now.Sub(last) < time.Hour {
			return nil, fmt.Errorf("Anonymous GitHub checks run at most hourly; sign in with gh for more frequent checks")
		}
		if now.Sub(gate.Window) >= time.Hour {
			gate.Window = now
			gate.Requests = 0
		}
		if gate.Requests >= 30 {
			return nil, fmt.Errorf("Anonymous GitHub hourly request budget exhausted; sign in with gh")
		}
		for key, at := range gate.Anonymous {
			if now.Sub(at) >= time.Hour {
				delete(gate.Anonymous, key)
			}
		}
		gate.Anonymous[key] = now
		gate.Requests++
		data, _ := json.Marshal(gate)
		if err := atomicfile.Write(path, data, 0600); err != nil {
			return nil, err
		}
	}
	var response *http.Response
	if authenticated {
		cfg, _ := ctx.Value(cliKey{}).(cliContext)
		if cfg.binary == "" {
			cfg.binary, _ = exec.LookPath("gh")
		}
		if cfg.binary != "" {
			// gh owns its network transport, so carry over the caller's HTTP
			// timeout explicitly. Its response body is fully buffered before
			// cancellation, unlike a streaming net/http response.
			cliCtx := ctx
			cancel := func() {}
			if client.Timeout > 0 {
				cliCtx, cancel = context.WithTimeout(ctx, client.Timeout)
			}
			response, err = cliRequest(cliCtx, req, token)
			cancel()
		} else {
			response, err = client.Do(req)
		}
	} else {
		response, err = client.Do(req)
	}
	if err != nil {
		return nil, err
	}
	now := time.Now()
	h := response.Header
	remaining, parseErr := strconv.Atoi(h.Get("X-RateLimit-Remaining"))
	limited := response.StatusCode == 429 || response.StatusCode == 403
	reserve := 100
	if !authenticated {
		reserve = 10
	}
	if limited || h.Get("Retry-After") != "" || (parseErr == nil && remaining < reserve) {
		gate.RetryAt = now.Add(time.Minute)
		if seconds, err := strconv.Atoi(h.Get("Retry-After")); err == nil && seconds > 0 {
			gate.RetryAt = now.Add(time.Duration(seconds) * time.Second)
		} else if date, err := http.ParseTime(h.Get("Retry-After")); err == nil && date.After(gate.RetryAt) {
			gate.RetryAt = date
		}
		if epoch, err := strconv.ParseInt(h.Get("X-RateLimit-Reset"), 10, 64); err == nil && parseErr == nil && remaining < reserve && time.Unix(epoch, 0).After(gate.RetryAt) {
			gate.RetryAt = time.Unix(epoch, 0).Add(time.Second)
		}
	}
	data, _ = json.Marshal(gate)
	if err := atomicfile.Write(path, data, 0600); err != nil {
		response.Body.Close()
		return nil, fmt.Errorf("save GitHub budget: %w", err)
	}
	return response, nil
}
