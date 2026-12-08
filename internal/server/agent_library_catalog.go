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
type libraryCatalogCheck struct {
	harness string
	done    chan struct{}
	data    json.RawMessage
	err     error
	at      time.Time
}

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
func (s *Server) sdkChatCatalog(ctx context.Context, harness, cwd, bundle, provider, model string) (json.RawMessage, error) {
	l := s.agentLibrary
	if l == nil {
		return s.inspectSDKChatCatalog(ctx, harness, cwd, bundle, provider, model)
	}
	if _, ok := libraryDefinition(harness); !ok {
		return s.inspectSDKChatCatalog(ctx, harness, cwd, bundle, provider, model)
	}
	s.reconcileLibraryAgent(harness, true)
	if provider == "" && isSDKConfiguredHarness(harness) {
		provider = "configured"
	}
	projectKey := libraryProjectFingerprint(cwd)
	l.mu.Lock()
	a := l.records[harness]
	revision, runtimeRevision := a.Revision, a.RuntimeRevision
	params, _ := json.Marshal([]any{harness, revision, runtimeRevision, cwd, bundle, provider, model, projectKey})
	key := string(params)
	if l.catalogs == nil {
		l.catalogs = map[string]*libraryCatalogCheck{}
	}
	if entry := l.catalogs[key]; entry != nil {
		select {
		case <-entry.done:
			if entry.err == nil && time.Since(entry.at) < 5*time.Minute {
				data := append(json.RawMessage(nil), entry.data...)
				l.mu.Unlock()
				return data, nil
			}
		default:
			l.mu.Unlock()
			select {
			case <-entry.done:
				return append(json.RawMessage(nil), entry.data...), entry.err
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
	}
	entry := &libraryCatalogCheck{harness: harness, done: make(chan struct{})}
	l.catalogs[key] = entry
	l.mu.Unlock()
	// A readiness worker already owns one of the two slots while waiting for its
	// nested discovery. Other clients use the same budget without nesting locks.
	alreadyHeld, _ := ctx.Value(libraryCheckSlot{}).(bool)
	timeout := 45 * time.Second
	if deadline, ok := ctx.Deadline(); alreadyHeld && ok {
		timeout = time.Until(deadline)
	}
	go func() {
		defer close(entry.done)
		checkCtx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		if !alreadyHeld {
			select {
			case l.slots <- struct{}{}:
				defer func() { <-l.slots }()
			case <-checkCtx.Done():
				entry.err = checkCtx.Err()
				return
			}
		}
		data, err := s.inspectSDKChatCatalog(checkCtx, harness, cwd, bundle, provider, model)
		s.reconcileLibraryAgent(harness, true)
		sameProject := libraryProjectFingerprint(cwd) == projectKey
		l.mu.Lock()
		defer l.mu.Unlock()
		current := l.records[harness]
		if current.Revision != revision || !sameProject {
			entry.err = errors.New("Agent configuration changed during model discovery; refresh the selected agent")
			return
		}
		entry.data, entry.err, entry.at = append(json.RawMessage(nil), data...), err, time.Now()
		current.discoveryError = err
		// A cold runtime can become observable during its own discovery. The result
		// belongs to that caller, but is not reused across another runtime revision.
		if current.RuntimeRevision != runtimeRevision {
			delete(l.catalogs, key)
		}
		// Bound retained selected/project keys without evicting live operations.
		if len(l.catalogs) > 128 {
			for k, old := range l.catalogs {
				if old == entry {
					continue
				}
				select {
				case <-old.done:
					delete(l.catalogs, k)
				default:
				}
				if len(l.catalogs) <= 96 {
					break
				}
			}
		}
	}()
	select {
	case <-entry.done:
		return append(json.RawMessage(nil), entry.data...), entry.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
