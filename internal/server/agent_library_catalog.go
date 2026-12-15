package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

type libraryCheckSlot struct{}

// Project-scoped discovery has the same ownership as selected readiness. Only
// declared configuration files are observed; neither rendering nor a timer
// executes this path. Credential contents never enter keys or public records.
func libraryProjectFingerprint(cwd string) string {
	h := sha256.New()
	for _, relative := range []string{".codex/config.toml", ".claude/settings.json", ".claude/settings.local.json", "opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".pi/settings.json"} {
		path := filepath.Join(cwd, relative)
		info, err := os.Stat(path)
		if err != nil {
			fmt.Fprintf(h, "%s:%v;", relative, err)
		} else {
			fmt.Fprintf(h, "%s:%v:%d:%d:%d;", relative, info.Mode(), info.Size(), info.ModTime().UnixNano(), libraryFileID(info))
		}
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

var errAntigravityDiscoveryChanged = errors.New("Antigravity configuration changed during discovery")

func (s *Server) sdkChatCatalog(ctx context.Context, harness, cwd, bundle, provider, model string) (json.RawMessage, error) {
	data, err := s.sdkChatCatalogOnce(ctx, harness, cwd, bundle, provider, model)
	// Native first-run setup creates its config directory during discovery.
	// Reobserve once under its new revision; no input or model turn is replayed.
	if harness == "antigravity" && errors.Is(err, errAntigravityDiscoveryChanged) && ctx.Err() == nil {
		return s.sdkChatCatalogOnce(ctx, harness, cwd, bundle, provider, model)
	}
	return data, err
}

func (s *Server) sdkChatCatalogOnce(ctx context.Context, harness, cwd, bundle, provider, model string) (json.RawMessage, error) {
	if _, traced := ctx.Value(sdkReadTraceKey{}).(string); !traced {
		ctx = context.WithValue(ctx, sdkReadTraceKey{}, sdkID())
	}
	l := s.agentLibrary
	_, known := libraryDefinition(harness)
	if l == nil || !known {
		key, _ := json.Marshal([]string{"catalog", harness, cwd, bundle, provider, model})
		return s.sdkChats.reads.get(ctx, string(key), harness+":catalog", 30*time.Second, func(loadCtx context.Context) (json.RawMessage, error) {
			return s.inspectSDKChatCatalog(loadCtx, harness, cwd, bundle, provider, model)
		})
	}
	s.reconcileLibraryAgent(harness, true)
	if provider == "" && isSDKConfiguredHarness(harness) {
		provider = "configured"
	}
	projectKey := libraryProjectFingerprint(cwd)
	l.mu.Lock()
	a := l.records[harness]
	revision, runtimeRevision := a.Revision, a.RuntimeRevision
	l.mu.Unlock()
	params, _ := json.Marshal([]any{"catalog", harness, revision, runtimeRevision, cwd, bundle, provider, model, projectKey})
	// One bounded coordinator owns interest, cancellation, negative backoff
	// and cache publication. Library revisions remain part of its key.
	return s.sdkChats.reads.get(ctx, string(params), harness+":catalog", 30*time.Second, func(loadCtx context.Context) (json.RawMessage, error) {
		alreadyHeld, _ := loadCtx.Value(libraryCheckSlot{}).(bool)
		if !alreadyHeld {
			select {
			case l.slots <- struct{}{}:
				defer func() { <-l.slots }()
			case <-loadCtx.Done():
				return nil, loadCtx.Err()
			}
		}
		data, err := s.inspectSDKChatCatalog(loadCtx, harness, cwd, bundle, provider, model)
		s.reconcileLibraryAgent(harness, true)
		sameProject := libraryProjectFingerprint(cwd) == projectKey
		l.mu.Lock()
		defer l.mu.Unlock()
		current := l.records[harness]
		if current.Revision != revision || !sameProject {
			if harness == "antigravity" && sameProject {
				return nil, errAntigravityDiscoveryChanged
			}
			return nil, errors.New("Agent configuration changed during model discovery; refresh the selected agent")
		}
		// A consumer leaving a view cancels its read, not the agent.
		// Keep previously confirmed health instead of publishing a false failure.
		if errors.Is(err, context.Canceled) {
			return nil, err
		}
		current.discoveryError = err
		if err == nil && (harness == "deepseek" || harness == "pi" || harness == "antigravity") {
			current.Ready = true
			current.Auth = "unknown"
			current.CheckedAt = time.Now()
		}
		return data, err
	})
}
