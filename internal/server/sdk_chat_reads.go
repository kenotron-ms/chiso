package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

type sdkReadTraceKey struct{}
type sdkReadEntry struct {
	operation   string
	done        chan struct{}
	result      json.RawMessage
	err         error
	expires     time.Time
	clients     int
	cancel      context.CancelFunc
	loadContext context.Context
}
type sdkReadCache struct {
	mu       sync.Mutex
	entries  map[string]*sdkReadEntry
	failures map[string]*sdkReadEntry
	gates    map[string]chan struct{}
}

// Only confirmed reads are cached. A failed refresh remains a failure; it never
// becomes a successful stale response. Keys include every discovery input.
// The shared load outlives individual browser cancellation, but has a finite
// deadline. Followers can leave independently without spawning replacement work.
func (c *sdkReadCache) get(ctx context.Context, key, operation string, ttl time.Duration, load func(context.Context) (json.RawMessage, error)) (json.RawMessage, error) {
	c.mu.Lock()
	if c.entries == nil {
		c.entries = make(map[string]*sdkReadEntry)
		c.failures = make(map[string]*sdkReadEntry)
	}
	if c.gates == nil {
		c.gates = make(map[string]chan struct{})
	}
	gate := c.gates[operation]
	if gate == nil {
		gate = make(chan struct{}, 1)
		c.gates[operation] = gate
	}
	now := time.Now()
	entry := c.entries[key]
	if entry != nil && !entry.expires.IsZero() && !now.Before(entry.expires) {
		delete(c.entries, key)
		entry = nil
	}
	if entry == nil {
		if failed := c.failures[operation]; failed != nil && now.Before(failed.expires) {
			c.mu.Unlock()
			return nil, failed.err
		}
		// Bound memory, including keys from abandoned folders and remote callers.
		for k, e := range c.entries {
			if !e.expires.IsZero() && !now.Before(e.expires) {
				delete(c.entries, k)
			}
		}
		for k, e := range c.failures {
			if !now.Before(e.expires) {
				delete(c.failures, k)
			}
		}
		if len(c.entries) >= 128 {
			for k, e := range c.entries {
				if !e.expires.IsZero() {
					delete(c.entries, k)
					break
				}
			}
			if len(c.entries) >= 128 {
				c.mu.Unlock()
				return nil, errors.New("settings discovery is busy; retry shortly")
			}
		}
		loadCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 40*time.Second)
		entry = &sdkReadEntry{operation: operation, done: make(chan struct{}), cancel: cancel, loadContext: loadCtx}
		c.entries[key] = entry
		go func() {
			defer cancel()
			var result json.RawMessage
			var err error
			select {
			case gate <- struct{}{}:
				defer func() { <-gate }()
				c.mu.Lock()
				failed := c.failures[operation]
				if failed != nil && time.Now().Before(failed.expires) {
					err = failed.err
				}
				c.mu.Unlock()
				if err == nil {
					err = loadCtx.Err()
					if err == nil {
						result, err = load(loadCtx)
					}
				}
			case <-loadCtx.Done():
				err = loadCtx.Err()
			}
			var payload map[string]json.RawMessage
			if err == nil && (json.Unmarshal(result, &payload) != nil || payload == nil) {
				err = errors.New("invalid harness settings response")
			}
			c.mu.Lock()
			entry.result, entry.err = result, err
			entry.expires = time.Now().Add(ttl)
			// Invalidation detaches old in-flight loads; they may finish for existing
			// callers but can never republish a pre-selection cache entry.
			if c.entries[key] == entry {
				if errors.Is(err, context.Canceled) {
					delete(c.entries, key)
				} else if err != nil {
					entry.expires = time.Now().Add(5 * time.Second)
					kind := sdkReadFailureKind(err)
					if kind == "timeout" || kind == "unavailable" {
						c.failures[operation] = entry
					}
				} else {
					delete(c.failures, operation)
				}
			}
			close(entry.done)
			c.mu.Unlock()
		}()
	}
	entry.clients++
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		entry.clients--
		if entry.clients == 0 {
			select {
			case <-entry.done:
			default:
				entry.cancel()
			}
		}
	}()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-entry.loadContext.Done():
		select {
		case <-entry.done:
			return append(json.RawMessage(nil), entry.result...), entry.err
		default:
			err := entry.loadContext.Err()
			if errors.Is(err, context.DeadlineExceeded) {
				c.mu.Lock()
				if c.entries[key] == entry {
					if c.failures == nil {
						c.failures = make(map[string]*sdkReadEntry)
					}
					c.failures[operation] = &sdkReadEntry{err: err, expires: time.Now().Add(5 * time.Second)}
				}
				c.mu.Unlock()
			}
			return nil, err
		}
	case <-entry.done:
		return append(json.RawMessage(nil), entry.result...), entry.err
	}
}

func (c *sdkReadCache) invalidate() {
	c.mu.Lock()
	c.entries = nil
	c.failures = nil
	c.mu.Unlock()
}

// Explicit selected-agent refresh does not discard unrelated chat settings.
func (c *sdkReadCache) invalidateOperation(operation string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for key, entry := range c.entries {
		if entry.operation == operation {
			delete(c.entries, key)
		}
	}
	delete(c.failures, operation)
}
func (c *sdkReadCache) pendingOperation(operation string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, entry := range c.entries {
		if entry.operation == operation && entry.clients > 0 && entry.loadContext.Err() == nil {
			select {
			case <-entry.done:
			default:
				return true
			}
		}
	}
	return false
}

func sdkReadKey(operation string, chat *sdkChat, provider string) string {
	value, _ := json.Marshal([]string{operation, chat.ID, chat.Harness, chat.NativeID, chat.ProjectPath, chat.Bundle, chat.Provider, chat.Model, chat.Effort, chat.Permission, chat.Mode, provider})
	return string(value)
}

func sdkReadFailureKind(err error) string {
	if err == nil {
		return "ok"
	}
	var timeout net.Error
	if errors.Is(err, context.DeadlineExceeded) || errors.As(err, &timeout) && timeout.Timeout() {
		return "timeout"
	}
	if errors.Is(err, context.Canceled) {
		return "canceled"
	}
	text := strings.ToLower(err.Error())
	switch {
	case strings.Contains(text, "unauthorized"), strings.Contains(text, "authentication"), strings.Contains(text, "sign in"), strings.Contains(text, "not authenticated"):
		return "authentication"
	case strings.Contains(text, "permission denied"), strings.Contains(text, "forbidden"):
		return "permission"
	case strings.Contains(text, "timed out"):
		return "timeout"
	case strings.Contains(text, "stopped"), strings.Contains(text, "unavailable"), strings.Contains(text, "connection refused"), strings.Contains(text, "enoent"):
		return "unavailable"
	default:
		return "native_error"
	}
}

// Native errors can contain prompts, credentials, paths and upstream bodies.
// Preserve a stable fingerprint and typed cause, never their raw contents.
func sdkReadError(w http.ResponseWriter, r *http.Request, receipt, harness, operation string, started time.Time, err error) {
	kind := sdkReadFailureKind(err)
	digest := sha256.Sum256([]byte(err.Error()))
	fingerprint := fmt.Sprintf("%x", digest[:8])
	message := "Could not load chat choices. Retry shortly; if this continues, check AI Settings."
	if kind == "authentication" {
		message = "Sign in to this agent in AI Settings, then retry."
	}
	if kind == "permission" {
		message = "This agent denied access. Check its permissions in AI Settings."
	}
	if harness == "amplifier-unified" {
		// Expose fixed recovery guidance, never the native error or response
		// body: those can contain credentials and other private configuration.
		text := strings.ToLower(err.Error())
		switch {
		case strings.Contains(text, "returned http 401"), strings.Contains(text, "returned http 403"):
			kind = "authentication"
			message = "Amplifier rejected the connection. Check its control token in Connection settings."
		case strings.Contains(text, "could not reach the configured host"), strings.Contains(text, "connection refused"):
			kind = "unavailable"
			message = "Could not reach Amplifier. Check that Unified is running and its address is correct in Connection settings."
		case strings.Contains(text, "local ca certificate"):
			kind = "configuration"
			message = "Amplifier's local HTTPS certificate is missing or invalid. Check the Unified installation's TLS configuration."
		case strings.Contains(text, "control token is unavailable"), strings.Contains(text, "control token is empty"):
			kind = "authentication"
			message = "Amplifier's control token could not be read. Check the Unified installation or reconnect to the host."
		}
	}
	log.Printf("sdk_read_failure receipt=%s route=%s machine=local harness=%s operation=%s elapsed_ms=%d timeout_ms=40000 kind=%s native_type=%T native_fingerprint=%s", receipt, r.Pattern, harness, operation, time.Since(started).Milliseconds(), kind, err, fingerprint)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Retry-After", "5")
	w.Header().Set("X-Chiso-Error-Origin", "application")
	w.Header().Set("X-Chiso-Error-Code", kind)
	w.Header().Set("X-Chiso-Read-ID", receipt)
	http.Error(w, fmt.Sprintf("%s Reference: %s (%s).", message, receipt, kind), http.StatusBadGateway)
}

// Reading options must not refresh or stop an existing shared runtime simply
// because an installed adapter changed. The next explicit chat action owns
// that migration and its active-turn checks.
func (h *sdkChatHost) ensureReadRuntime(ctx context.Context, harness string) error {
	h.runtimeGate.RLock()
	h.mu.Lock()
	ready := harness == "amplifier" && h.ampSup != nil && !h.ampStopped || harness != "amplifier" && h.running && !h.manualStopped
	h.mu.Unlock()
	h.runtimeGate.RUnlock()
	if ready {
		return nil
	}
	// Selected preparation is an explicit operation, not background polling.
	// Do not let a cached unavailable sample prevent its cold recovery.
	versions := sdkRuntimeFingerprintsContext(ctx)
	if harness != "" && harness != "amplifier" {
		versions[harness] = sdkRuntimeAdmissionIdentityContext(ctx, harness)
		if !versions[harness].Known {
			return runtimeAdmissionRefused("Agent settings unavailable")
		}
	}
	h.runtimeGate.Lock()
	defer h.runtimeGate.Unlock()
	h.lifecycleMu.Lock()
	defer h.lifecycleMu.Unlock()
	h.mu.Lock()
	running, stopped := h.running, h.manualStopped
	amplifierReady, amplifierStopped := h.ampSup != nil, h.ampStopped
	h.mu.Unlock()
	if harness == "amplifier" {
		if amplifierStopped {
			return errors.New("Amplifier chat runtime is stopped; restart it in AI Settings")
		}
		if amplifierReady {
			return nil
		}
	} else {
		if stopped {
			return errors.New("shared chat runtime is stopped; restart it in AI Settings")
		}
		if running {
			return nil
		}
	}
	return h.ensureRuntimeLocked(harness, versions)
}
