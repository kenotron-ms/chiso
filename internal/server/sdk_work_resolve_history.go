package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

func resolveCallArchivePath(root, id string) string {
	digest := sha256.Sum256([]byte(id))
	return filepath.Join(root, "chiso-call-history", hex.EncodeToString(digest[:])+".json")
}

// Older settled reads leave the public Work snapshot, but their private identity
// and invocation receipt remain addressable for retries and recovery forever.
func retainedResolveCall(root, id string, calls []sdkWorkResolveCall) (sdkWorkResolveCall, bool, error) {
	for _, call := range calls {
		if call.ID == id {
			return call, true, nil
		}
	}
	body, err := os.ReadFile(resolveCallArchivePath(root, id))
	if os.IsNotExist(err) {
		return sdkWorkResolveCall{}, false, nil
	}
	if err != nil {
		return sdkWorkResolveCall{}, false, err
	}
	var call sdkWorkResolveCall
	if json.Unmarshal(body, &call) != nil || call.ID != id || !call.Applied {
		return call, false, errors.New("invalid retained Resolve call identity")
	}
	return call, true, nil
}

func compactResolveReads(root string, calls []sdkWorkResolveCall) ([]sdkWorkResolveCall, error) {
	settled := make(map[string]bool)
	for _, call := range calls {
		// Applied is set only after the app projects a retained result. These
		// read-only calls have no unresolved effect to fence. Their potentially
		// large response bodies need not be decoded again under the chat lock.
		if call.Applied && slices.Contains([]string{"observe", "wait", "pending", "receipt", "monitor"}, call.Capability) {
			settled[call.ID] = true
		}
	}
	remaining := len(settled)
	if remaining <= 100 {
		return calls, nil
	}
	if err := os.MkdirAll(filepath.Join(root, "chiso-call-history"), 0700); err != nil {
		return nil, err
	}
	kept := make([]sdkWorkResolveCall, 0, len(calls))
	for _, call := range calls {
		if remaining > 100 && settled[call.ID] {
			body, err := json.Marshal(call)
			if err != nil {
				return nil, err
			}
			if err := atomicfile.Write(resolveCallArchivePath(root, call.ID), body, 0600); err != nil {
				return nil, err
			}
			remaining--
			continue
		}
		kept = append(kept, call)
	}
	return kept, nil
}
