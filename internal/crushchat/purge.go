package crushchat

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	crush "github.com/charmbracelet/crush/chisoembedded"
)

func (h *Host) purge(ctx context.Context, a map[string]any) (json.RawMessage, error) {
	id, native := str(a, "sessionId"), str(a, "nativeId")
	decoded, err := hex.DecodeString(id)
	if err != nil || len(decoded) != 16 || native == "" || a["exclusivelyOwned"] != true {
		return nil, errors.New("Native ownership is required")
	}
	directory := filepath.Join(h.dir, id)
	if _, err = os.Stat(directory); os.IsNotExist(err) {
		return json.RawMessage(`{"status":"absent"}`), nil
	} else if err != nil {
		return nil, err
	}
	h.mu.Lock()
	s := h.sessions[id]
	h.mu.Unlock()
	var engine *crush.Runtime
	if s != nil {
		s.mu.Lock()
		busy := len(s.pending) > 0
		matches := s.native == native
		s.mu.Unlock()
		if busy || !matches {
			return nil, errors.New("Native session changed or is active")
		}
		engine = s.runtime
	} else {
		cwd := str(a, "cwd")
		if !filepath.IsAbs(cwd) {
			return nil, errors.New("Native workspace is required")
		}
		engine, err = crush.Open(ctx, cwd, directory, func(crush.Event) {})
		if err != nil {
			return nil, err
		}
	}
	if err = engine.Delete(ctx, native); err != nil {
		if s == nil {
			_ = engine.Close()
		}
		return nil, err
	}
	h.mu.Lock()
	delete(h.sessions, id)
	h.mu.Unlock()
	if err = engine.Close(); err != nil {
		return nil, err
	}
	if err = os.RemoveAll(directory); err != nil {
		return nil, err
	}
	return json.RawMessage(`{"status":"deleted"}`), nil
}
