package server

import (
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"unicode"

	"github.com/kenotron-ms/chiso/internal/secretfile"
)

var antigravitySettingsMu sync.Mutex

func antigravityKeyStore() (*secretfile.Store, error) {
	path, err := antigravityModePath()
	if err != nil {
		return nil, err
	}
	return secretfile.New(filepath.Join(filepath.Dir(path), "secrets", "antigravity-api-key")), nil
}

func antigravityAPIKey() string {
	store, err := antigravityKeyStore()
	if err != nil {
		return ""
	}
	key, err := store.Load()
	if err != nil {
		return ""
	}
	if key != "" {
		return key
	}
	return sdkAmplifierProviderKey("GEMINI_API_KEY")
}

func (s *Server) handleAntigravityAuth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	antigravitySettingsMu.Lock()
	defer antigravitySettingsMu.Unlock()
	store, err := antigravityKeyStore()
	if err != nil {
		http.Error(w, "Key storage unavailable", http.StatusInternalServerError)
		return
	}
	if r.Method != http.MethodGet {
		if r.Method != http.MethodPut {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var input struct {
			Mode      string  `json:"mode"`
			APIKey    *string `json:"apiKey"`
			RemoveKey bool    `json:"removeKey"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&input) != nil || (input.Mode != "google" && input.Mode != "api-key") || (input.RemoveKey && input.APIKey != nil) {
			http.Error(w, "Choose a sign-in method", http.StatusBadRequest)
			return
		}
		if input.APIKey != nil {
			key := strings.TrimSpace(*input.APIKey)
			if key == "" || len(key) > 4096 || strings.ContainsFunc(key, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) {
				http.Error(w, "Enter a Gemini API key", http.StatusBadRequest)
				return
			}
			err = store.Save(key)
		} else if input.RemoveKey {
			err = store.Clear()
		}
		if err != nil {
			http.Error(w, "Couldn’t save API key", http.StatusInternalServerError)
			return
		}
		if input.Mode != antigravityMode() {
			s.cancelAntigravityLogin()
		}
		path, pathErr := antigravityModePath()
		if pathErr == nil {
			pathErr = secretfile.New(path).Save(input.Mode)
		}
		if pathErr != nil {
			http.Error(w, "Couldn’t save sign-in method", http.StatusInternalServerError)
			return
		}
		// Changing settings never stops a chat or replays its accepted input.
		// New native processes read the selected mode and the scoped key.
		s.sdkChats.reads.invalidateOperation("antigravity:catalog")
	}
	_, supported := antigravityCLIArchives[runtime.GOOS+"/"+runtime.GOARCH]
	reason := ""
	if !supported {
		reason = antigravityUnsupportedReason
	}
	writeSDKJSON(w, http.StatusOK, map[string]any{
		"mode": antigravityMode(), "apiKeyDetected": antigravityAPIKey() != "", "apiKeySaved": store.Present(),
		"installed": antigravityAvailable(), "installSupported": supported, "installUnsupportedReason": reason,
	})
}
