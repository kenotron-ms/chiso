package server

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	crush "github.com/charmbracelet/crush/chisoembedded"
	"github.com/kenotron-ms/chiso/internal/ai"
	"github.com/kenotron-ms/chiso/internal/identity"
	"github.com/kenotron-ms/chiso/internal/secretfile"
)

var sharedProviderMu sync.Mutex
var providerEnvName = regexp.MustCompile(`^[A-Z][A-Z0-9_]*$`)

func sharedProviderStore(id string) *secretfile.Store {
	if id == "anthropic" {
		return secretfile.New(ai.DefaultKeyPath())
	}
	base := os.Getenv("XDG_CONFIG_HOME")
	if base == "" {
		home, _ := os.UserHomeDir()
		base = filepath.Join(home, ".config")
	}
	return secretfile.New(filepath.Join(identity.Directory(base), "provider-keys", id))
}

func sharedProviderKey(p crush.Provider) (string, string) {
	if key, err := sharedProviderStore(p.ID).Load(); err == nil && key != "" {
		return key, "settings"
	}

	if providerEnvName.MatchString(p.Env) {
		if key := os.Getenv(p.Env); key != "" {
			return key, "env"
		}
	}
	return "", "none"
}

// Keys stay on this execution host. They are never returned through a settings
// response, model catalog, event, or remote-agent connection.
func sharedProviderKeys() map[string]string {
	sharedProviderMu.Lock()
	defer sharedProviderMu.Unlock()
	result := map[string]string{}
	for _, p := range crush.ProviderCatalog() {
		if key, _ := sharedProviderKey(p); key != "" {
			result[p.ID] = key
		}
	}
	return result
}

func sharedProviderEnv() []string {
	keys := sharedProviderKeys()
	env := []string{}
	for _, p := range crush.ProviderCatalog() {
		if key := keys[p.ID]; key != "" && providerEnvName.MatchString(p.Env) {
			env = append(env, p.Env+"="+key)
		}
	}
	return env
}

func (s *Server) handleAIProviders(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	sharedProviderMu.Lock()
	defer sharedProviderMu.Unlock()
	type connection struct {
		ID         string `json:"id"`
		Name       string `json:"name"`
		Configured bool   `json:"configured"`
		Source     string `json:"source"`
		Saved      bool   `json:"saved"`
	}
	providers := []connection{}
	for _, p := range crush.ProviderCatalog() {
		// Multi-field cloud account setup and subscription logins stay with the
		// harness. This surface configures reusable API keys only.
		if !p.FixedEndpoint || !providerEnvName.MatchString(p.Env) {
			continue
		}
		key, source := sharedProviderKey(p)
		providers = append(providers, connection{p.ID, p.Name, key != "", source, sharedProviderStore(p.ID).Present()})
	}
	writeAIJSON(w, http.StatusOK, providers)
}

func (s *Server) handleAIProviderKey(w http.ResponseWriter, r *http.Request) {
	if !s.connectionRequestMutation(w, r) {
		return
	}
	id := r.PathValue("provider")
	known := false
	for _, p := range crush.ProviderCatalog() {
		if p.ID == id && p.FixedEndpoint && providerEnvName.MatchString(p.Env) {
			known = true
			break
		}
	}
	if !known {
		writeAIError(w, http.StatusNotFound, "Unknown provider")
		return
	}
	sharedProviderMu.Lock()
	var err error
	if r.Method == http.MethodDelete {
		if id == "anthropic" {
			_, err = s.ai.ClearKey()
		} else {
			err = sharedProviderStore(id).Clear()
		}
	} else {
		var req struct {
			APIKey string `json:"apiKey"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&req) != nil || strings.TrimSpace(req.APIKey) == "" || strings.ContainsAny(req.APIKey, "\x00\r\n") {
			sharedProviderMu.Unlock()
			writeAIError(w, http.StatusBadRequest, "Enter an API key")
			return
		}
		if id == "anthropic" {
			_, err = s.ai.SaveKey(req.APIKey)
		} else {
			err = sharedProviderStore(id).Save(req.APIKey)
		}
	}
	sharedProviderMu.Unlock()
	if err != nil {
		writeAIError(w, http.StatusInternalServerError, "Could not save provider")
		return
	}
	s.sdkChats.reads.invalidate()
	w.Header().Set("Cache-Control", "no-store")
	writeAIJSON(w, http.StatusOK, map[string]bool{"saved": r.Method != http.MethodDelete})
}

func sharedProviderStamp() string {
	facts := []any{}
	for _, p := range crush.ProviderCatalog() {
		info, err := os.Stat(sharedProviderStore(p.ID).Path())
		if err == nil {
			facts = append(facts, []any{p.ID, info.Size(), info.ModTime().UnixNano(), libraryFileID(info)})
		} else {
			facts = append(facts, []any{p.ID, os.IsNotExist(err)})
		}
		if providerEnvName.MatchString(p.Env) {
			facts = append(facts, os.Getenv(p.Env))
		}
	}
	return runtimeIdentityDigest(facts)
}
