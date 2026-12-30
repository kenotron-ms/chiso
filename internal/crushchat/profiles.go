package crushchat

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	crush "github.com/charmbracelet/crush/chisoembedded"
	"github.com/kenotron-ms/chiso/internal/secretfile"
)

// Profile IDs are durable model namespaces. Names are display-only. Keys and
// provider-managed sign-ins live outside this document.
type Profile struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Provider string   `json:"provider"`
	Protocol string   `json:"protocol"`
	BaseURL  string   `json:"baseUrl,omitempty"`
	Models   []string `json:"models,omitempty"`
}

var profileID = regexp.MustCompile("^chiso-[a-f0-9]{32}$")

func ReadProfiles(root string) ([]Profile, error) {
	data, err := os.ReadFile(filepath.Join(root, "provider-profiles.json"))
	if os.IsNotExist(err) {
		return []Profile{}, nil
	}
	if err != nil {
		return nil, err
	}
	var list []Profile
	if json.Unmarshal(data, &list) != nil {
		return nil, errors.New("Unreadable provider profiles")
	}
	for _, p := range list {
		if !profileID.MatchString(p.ID) {
			return nil, errors.New("Invalid provider profile")
		}
	}
	return list, nil
}
func (p Profile) Key(root string) *secretfile.Store {
	return secretfile.New(filepath.Join(root, "profile-keys", p.ID))
}
func (p Profile) Account(root string) string {
	return filepath.Join(root, "provider-accounts", p.ID, "crush.json")
}
func (h *Host) profiles() ([]Profile, error) { return ReadProfiles(filepath.Dir(h.dir)) }
func (h *Host) addProfiles(providers map[string]any) error {
	list, err := h.profiles()
	if err != nil {
		return err
	}
	for _, p := range list {
		if p.Protocol == "subscription" {
			continue
		}
		key, err := p.Key(filepath.Dir(h.dir)).Load()
		if err != nil {
			return err
		}
		// Never let a keyless local endpoint inherit SDK environment credentials.
		if key == "" {
			key = "chiso-local-no-key"
		}
		models := []map[string]any{}
		for _, id := range p.Models {
			models = append(models, map[string]any{"id": id, "name": id, "context_window": 32768, "default_max_tokens": 4096})
		}
		providers[p.ID] = map[string]any{"type": p.Protocol, "name": p.Name, "base_url": p.BaseURL, "api_key": strings.NewReplacer("\\", "\\\\", "$", "\\$", "`", "\\`").Replace(key), "models": models, "discover_models": false}
	}
	return nil
}

func (h *Host) accountPath(p Profile) string {
	if p.ID == "" {
		return ""
	}
	return p.Account(filepath.Dir(h.dir))
}
func (p Profile) nativeModel(model string) string {
	if p.ID != "" && strings.HasPrefix(model, p.ID+"/") {
		return p.Provider + strings.TrimPrefix(model, p.ID)
	}
	return model
}
func (h *Host) accountFor(model string) (Profile, error) {
	id, _, _ := strings.Cut(model, "/")
	if !profileID.MatchString(id) {
		return Profile{}, nil
	}
	profiles, err := h.profiles()
	if err != nil {
		return Profile{}, err
	}
	for _, p := range profiles {
		if p.ID != id {
			continue
		}
		if p.Protocol != "subscription" {
			return Profile{}, nil
		}
		accounts, err := crush.AccountsAt(h.accountPath(p))
		if err != nil || !accounts[p.Provider].SignedIn {
			return Profile{}, errors.New("Sign in to this subscription")
		}
		return p, nil
	}
	return Profile{}, errors.New("Unknown provider connection")
}
func (h *Host) addAccounts(ctx context.Context, catalog *crush.Catalog) {
	profiles, _ := h.profiles()
	for _, p := range profiles {
		if p.Protocol != "subscription" {
			continue
		}
		accounts, err := crush.AccountsAt(h.accountPath(p))
		if err != nil || !accounts[p.Provider].SignedIn {
			continue
		}
		models, err := crush.AccountModels(ctx, filepath.Join(filepath.Dir(h.dir), "provider-auth", p.ID), p.Provider, h.accountPath(p))
		if err != nil {
			continue
		}
		for _, m := range models {
			m.ID = p.ID + "/" + m.ID
			m.Label = p.Name + " · " + m.Label
			catalog.Models = append(catalog.Models, m)
			if catalog.Model == "" {
				catalog.Model = m.ID
				catalog.DefaultModel = m.ID
			}
		}
	}
}
