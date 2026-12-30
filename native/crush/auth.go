package crushembedded

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/charmbracelet/crush/internal/config"
	"github.com/charmbracelet/crush/internal/oauth"
	"github.com/charmbracelet/crush/internal/oauth/copilot"
	"github.com/charmbracelet/crush/internal/oauth/grok"
	"github.com/charmbracelet/crush/internal/oauth/hyper"
	"github.com/charmbracelet/crush/internal/oauth/openai"
)

// Refresh credentials remain owned by one execution workspace. This metadata
// API never returns a token, refresh token, verifier, or client secret.
type ProviderAccount struct {
	SignedIn bool `json:"signedIn"`
}

func SubscriptionProviders() map[string]string {
	return map[string]string{"openai": "ChatGPT", "copilot": "GitHub Copilot", "grok": "Grok", "hyper": "Charm Hyper"}
}
func ProviderAccounts() (map[string]ProviderAccount, error) {
	root := os.Getenv("CRUSH_GLOBAL_DATA")
	if root == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		root = filepath.Join(home, ".local/share/crush")
	}
	return AccountsAt(filepath.Join(root, "crush.json"))
}
func AccountsAt(path string) (map[string]ProviderAccount, error) {
	if path == "" {
		return ProviderAccounts()
	}
	result := map[string]ProviderAccount{}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return result, nil
	}
	if err != nil {
		return nil, err
	}
	var profile struct {
		Providers map[string]struct {
			OAuth *oauth.Token `json:"oauth"`
		} `json:"providers"`
	}
	if err = json.Unmarshal(data, &profile); err != nil {
		return nil, err
	}
	for id, p := range profile.Providers {
		result[id] = ProviderAccount{SignedIn: p.OAuth != nil && p.OAuth.AccessToken != ""}
	}
	return result, nil
}
func authStore(ctx context.Context, dir, account string) (*config.ConfigStore, error) {
	work := filepath.Join(dir, "work")
	if err := os.MkdirAll(work, 0700); err != nil {
		return nil, err
	}
	return config.LoadWithAccount(ctx, work, dir, false, account)
}
func ClearSubscription(ctx context.Context, dir, provider string) error {
	return ClearAccount(ctx, dir, provider, "")
}
func ClearAccount(ctx context.Context, dir, provider, account string) error {
	if _, ok := SubscriptionProviders()[provider]; !ok {
		return nil
	}
	store, err := authStore(ctx, dir, account)
	if err != nil {
		return err
	}
	return store.SetProviderAPIKey(config.ScopeGlobal, provider, "")
}

type LoginPrompt struct {
	URL       string    `json:"url"`
	Code      string    `json:"code,omitempty"`
	ExpiresAt time.Time `json:"expiresAt"`
}
type Login struct {
	Prompt LoginPrompt
	wait   func(context.Context) (*oauth.Token, error)
	close  func()
}

func (l *Login) Close() {
	if l.close != nil {
		l.close()
	}
}
func BeginLogin(ctx context.Context, provider string) (*Login, error) {
	prompt := LoginPrompt{ExpiresAt: time.Now().Add(10 * time.Minute)}
	switch provider {
	case "openai":
		flow, err := openai.StartBrowserFlow()
		if err != nil {
			return nil, err
		}
		prompt.URL = flow.URL()
		return &Login{Prompt: prompt, wait: flow.Wait, close: flow.Close}, nil
	case "copilot":
		code, err := copilot.RequestDeviceCode(ctx)
		if err != nil {
			return nil, err
		}
		prompt.URL = code.VerificationURI
		prompt.Code = code.UserCode
		prompt.ExpiresAt = time.Now().Add(time.Duration(code.ExpiresIn) * time.Second)
		return &Login{Prompt: prompt, wait: func(ctx context.Context) (*oauth.Token, error) { return copilot.PollForToken(ctx, code) }}, nil
	case "grok":
		code, err := grok.RequestDeviceCode(ctx)
		if err != nil {
			return nil, err
		}
		prompt.URL = code.VerificationURI
		prompt.Code = code.UserCode
		prompt.ExpiresAt = time.Now().Add(time.Duration(code.ExpiresIn) * time.Second)
		return &Login{Prompt: prompt, wait: func(ctx context.Context) (*oauth.Token, error) {
			return grok.PollForToken(ctx, code.DeviceCode, code.ExpiresIn)
		}}, nil
	case "hyper":
		code, err := hyper.InitiateDeviceAuth(ctx)
		if err != nil {
			return nil, err
		}
		prompt.URL = code.VerificationURL
		prompt.Code = code.UserCode
		prompt.ExpiresAt = time.Now().Add(time.Duration(code.ExpiresIn) * time.Second)
		return &Login{Prompt: prompt, wait: func(ctx context.Context) (*oauth.Token, error) {
			refresh, err := hyper.PollForToken(ctx, code.DeviceCode, code.ExpiresIn)
			if err != nil {
				return nil, err
			}
			return hyper.ExchangeToken(ctx, refresh)
		}}, nil
	default:
		return nil, errors.New("Provider subscription sign-in unavailable")
	}
}

// Complete uses the native provider's exchange, model enrichment and refresh
// lock. commit linearizes cancellation before credentials are persisted.
func (l *Login) Complete(ctx context.Context, dir, provider, account string, commit func(func() error) error) error {
	defer l.Close()
	token, err := l.wait(ctx)
	if err != nil {
		return err
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	store, err := authStore(ctx, dir, account)
	if err != nil {
		return err
	}
	return commit(func() error { return store.SetProviderAPIKey(config.ScopeGlobal, provider, token) })
}

func AccountModels(ctx context.Context, dir, provider, account string) ([]Model, error) {
	store, err := authStore(ctx, dir, account)
	if err != nil {
		return nil, err
	}
	for _, p := range store.Config().UsableProviders() {
		if p.ID == provider && p.OAuthToken != nil {
			var models []Model
			for _, m := range p.UsableModels() {
				models = append(models, Model{ID: m.ID, Label: m.Name, Efforts: m.ReasoningEffortLevels()})
			}
			return models, nil
		}
	}
	return nil, nil
}
