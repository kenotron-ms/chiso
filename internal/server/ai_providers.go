package server

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	crush "github.com/charmbracelet/crush/chisoembedded"
	"github.com/kenotron-ms/chiso/internal/ai"
	"github.com/kenotron-ms/chiso/internal/crushchat"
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

// Public settings expose credential metadata only. Optional Termux key
// mirroring uses its separate, explicitly paired private transport.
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
		ID               string             `json:"id"`
		Name             string             `json:"name"`
		Configured       bool               `json:"configured"`
		Source           string             `json:"source"`
		Saved            bool               `json:"saved"`
		APIKey           bool               `json:"apiKey"`
		Subscription     bool               `json:"subscription"`
		SignedIn         bool               `json:"signedIn"`
		Profile          *crushchat.Profile `json:"profile,omitempty"`
		SupportsProfiles bool               `json:"supportsProfiles,omitempty"`
		SubscriptionName string             `json:"subscriptionName,omitempty"`
	}
	providers := []connection{}
	accounts := map[string]crush.ProviderAccount{}
	subscriptions := map[string]string{}
	if nativeProviderOnly() {
		var err error
		accounts, err = crush.ProviderAccounts()
		if err != nil {
			writeAIError(w, 503, "Provider status unavailable")
			return
		}
		subscriptions = crush.SubscriptionProviders()
	}
	seen := map[string]bool{}
	for _, p := range crush.ProviderCatalog() {
		// Fixed-endpoint API keys are reusable; native mobile also exposes the
		// bundled provider login flows.
		if !p.FixedEndpoint || !providerEnvName.MatchString(p.Env) {
			continue
		}
		key, source := sharedProviderKey(p)
		providers = append(providers, connection{ID: p.ID, Name: p.Name, Configured: key != "" || accounts[p.ID].SignedIn, Source: source, Saved: sharedProviderStore(p.ID).Present(), APIKey: true, Subscription: subscriptions[p.ID] != "", SignedIn: accounts[p.ID].SignedIn, SubscriptionName: subscriptions[p.ID]})
		seen[p.ID] = true
	}
	for _, id := range []string{"copilot", "grok", "hyper"} {
		if name := subscriptions[id]; name != "" && !seen[id] {
			providers = append(providers, connection{ID: id, Name: name, Configured: accounts[id].SignedIn, SignedIn: accounts[id].SignedIn, Subscription: true, SubscriptionName: name})
		}
	}
	for i, p := range providers {
		endpoint, _, _ := crush.ProfileDefaults(p.ID)
		providers[i].SupportsProfiles = endpoint != ""
	}
	profiles, err := crushchat.ReadProfiles(s.sdkChats.dir)
	if err != nil {
		writeAIError(w, 500, "Could not read connections")
		return
	}
	for _, p := range profiles {
		row := connection{ID: p.ID, Name: p.Name, Profile: &p, Configured: true, Source: "profile"}
		if p.Protocol == "subscription" {
			accounts, _ := crush.AccountsAt(p.Account(s.sdkChats.dir))
			row.SignedIn = accounts[p.Provider].SignedIn
			row.Configured = row.SignedIn
			row.Subscription = true
			row.SubscriptionName = crush.SubscriptionProviders()[p.Provider]
		}
		providers = append(providers, row)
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
	var key string
	if r.Method != http.MethodDelete {
		var req struct {
			APIKey string `json:"apiKey"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024)).Decode(&req) != nil || strings.TrimSpace(req.APIKey) == "" || strings.ContainsAny(req.APIKey, "\x00\r\n") {
			writeAIError(w, 400, "Enter an API key")
			return
		}
		key = req.APIKey
		if s.providerAuth != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
			err := s.prepareNativeAPIKey(ctx, id)
			cancel()
			if err != nil {
				writeAIError(w, 409, "Finish the current sign-in")
				return
			}
		}
	}
	sharedProviderMu.Lock()
	var err error
	// Fence phone imports before an explicit edit, even if the later key write fails.
	if nativeProviderOnly() {
		err = markNativeProviderOwned(id)
	}
	if err != nil {
		sharedProviderMu.Unlock()
		writeAIError(w, 500, "Could not save provider")
		return
	}
	if r.Method == http.MethodDelete {
		if id == "anthropic" {
			_, err = s.ai.ClearKey()
		} else {
			err = sharedProviderStore(id).Clear()
		}
	} else {
		if id == "anthropic" {
			_, err = s.ai.SaveKey(key)
		} else {
			err = sharedProviderStore(id).Save(key)
		}
	}
	sharedProviderMu.Unlock()
	if err != nil {
		writeAIError(w, http.StatusInternalServerError, "Could not save provider")
		return
	}
	s.sdkChats.reads.invalidate()
	if s.termux != nil && s.termux.manager.Status().State == "connected" {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		_ = s.syncTermuxProviders(ctx)
		cancel()
	}
	w.Header().Set("Cache-Control", "no-store")
	writeAIJSON(w, http.StatusOK, map[string]bool{"saved": r.Method != http.MethodDelete})
}

func sharedProviderStamp() string {
	facts := []any{}
	if info, err := os.Stat(filepath.Join(sdkDataDir(), "provider-profiles.json")); err == nil {
		facts = append(facts, info.ModTime().UnixNano(), libraryFileID(info))
	}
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
