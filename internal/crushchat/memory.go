package crushchat

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	crush "github.com/charmbracelet/crush/chisoembedded"
)

func (h *Host) processMemory(ctx context.Context, a map[string]any) (json.RawMessage, error) {
	if err := os.MkdirAll(h.dir, 0700); err != nil {
		return nil, err
	}
	directory, err := os.MkdirTemp(h.dir, "memory-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(directory)
	profile, err := h.accountFor(str(a, "model"))
	if err != nil {
		return nil, err
	}
	if err = h.prepare(filepath.Base(directory), profile); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 85*time.Second)
	defer cancel()
	engine, err := crush.OpenAccount(ctx, directory, directory, h.accountPath(profile), func(crush.Event) {})
	if err != nil {
		return nil, err
	}
	defer engine.Close()
	output, model, err := engine.Memory(ctx, profile.nativeModel(str(a, "model")), str(a, "effort"), str(a, "purpose"), str(a, "content"))
	if err != nil {
		return nil, err
	}
	return json.Marshal(map[string]any{"output": output, "model": model})
}
