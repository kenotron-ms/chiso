package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	crush "github.com/charmbracelet/crush/chisoembedded"
	"github.com/kenotron-ms/chiso/internal/crushchat"
)

type providerAuthStatus struct {
	Provider  string    `json:"provider"`
	ClientRef string    `json:"clientRef,omitempty"`
	State     string    `json:"state"`
	SignedIn  bool      `json:"signedIn"`
	URL       string    `json:"url,omitempty"`
	Code      string    `json:"code,omitempty"`
	ExpiresAt time.Time `json:"expiresAt,omitempty"`
}
type providerAuthOperation struct {
	status providerAuthStatus
	cancel context.CancelFunc
	login  *crush.Login
	done   chan struct{}
}
type providerAuthController struct {
	mu         sync.Mutex
	operations map[string]*providerAuthOperation
}

func (s *Server) installNativeProviderAuth(protect func(http.Handler) http.Handler) {
	s.providerAuth = &providerAuthController{operations: map[string]*providerAuthOperation{}}
	for _, route := range []string{"GET /api/ai/providers/{provider}/auth", "POST /api/ai/providers/{provider}/auth", "DELETE /api/ai/providers/{provider}/auth", "POST /api/ai/providers/{provider}/auth/disconnect"} {
		s.mux.Handle(route, protect(http.HandlerFunc(s.handleNativeProviderAuth)))
	}
}
func (c *providerAuthController) snapshotProfile(id, provider, account string) (providerAuthStatus, error) {
	accounts, err := crush.AccountsAt(account)
	if err != nil {
		return providerAuthStatus{}, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	status := providerAuthStatus{Provider: id, State: "disconnected", SignedIn: accounts[provider].SignedIn}
	if status.SignedIn {
		status.State = "signed-in"
	}
	if op := c.operations[id]; op != nil {
		status = op.status
		status.SignedIn = accounts[provider].SignedIn
		if status.SignedIn && (status.State == "starting" || status.State == "waiting") {
			status.State = "signed-in"
		}
	}
	return status, nil
}
func (s *Server) handleNativeProviderAuth(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("provider")
	provider, account := id, ""
	if strings.HasPrefix(id, "chiso-") {
		sharedProviderMu.Lock()
		defer sharedProviderMu.Unlock()
		profiles, _ := crushchat.ReadProfiles(s.sdkChats.dir)
		for _, p := range profiles {
			if p.ID == id && p.Protocol == "subscription" {
				provider, account = p.Provider, p.Account(s.sdkChats.dir)
				break
			}
		}
	}
	if _, ok := crush.SubscriptionProviders()[provider]; !ok || (account == "" && !nativeProviderOnly()) {
		writeAIError(w, 404, "Subscription sign-in unavailable")
		return
	}
	c := s.providerAuth
	if r.Method != http.MethodGet && !s.connectionRequestMutation(w, r) {
		return
	}
	if r.Method == http.MethodGet {
		status, err := c.snapshotProfile(id, provider, account)
		if err != nil {
			writeAIError(w, 503, "Sign-in status unavailable")
			return
		}
		nativeJSON(w, 200, status)
		return
	}
	var request struct {
		ClientRef string `json:"clientRef"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&request) != nil || request.ClientRef == "" || len(request.ClientRef) > 128 {
		writeAIError(w, 400, "Sign-in identity required")
		return
	}
	if r.Method == http.MethodDelete {
		c.mu.Lock()
		op := c.operations[id]
		if op != nil && op.status.ClientRef == request.ClientRef && (op.status.State == "starting" || op.status.State == "waiting") {
			op.status.State = "cancelled"
			op.status.URL = ""
			op.status.Code = ""
			op.cancel()
			if op.login != nil {
				op.login.Close()
			}
		}
		c.mu.Unlock()
	} else if r.Pattern == "POST /api/ai/providers/{provider}/auth/disconnect" {
		c.disconnect(s, id, provider, account, request.ClientRef)
	} else {
		accounts, err := crush.AccountsAt(account)
		if err != nil {
			writeAIError(w, 503, "Sign-in status unavailable")
			return
		}
		if !accounts[provider].SignedIn {
			c.begin(s, id, provider, account, request.ClientRef)
		}
	}
	status, err := c.snapshotProfile(id, provider, account)
	if err != nil {
		writeAIError(w, 503, "Sign-in status unavailable")
		return
	}
	nativeJSON(w, 200, status)
}
func (c *providerAuthController) begin(s *Server, id, provider, account, ref string) {
	c.mu.Lock()
	old := c.operations[id]
	if old != nil && (old.status.ClientRef == ref || old.status.State == "starting" || old.status.State == "waiting" || old.status.State == "saving" || old.status.State == "disconnecting") {
		c.mu.Unlock()
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	op := &providerAuthOperation{status: providerAuthStatus{Provider: id, ClientRef: ref, State: "starting"}, cancel: cancel, done: make(chan struct{})}
	c.operations[id] = op
	c.mu.Unlock()
	go func() {
		defer close(op.done)
		defer cancel()
		login, err := crush.BeginLogin(ctx, provider)
		if err == nil {
			c.mu.Lock()
			if c.operations[id] != op || op.status.State == "cancelled" {
				c.mu.Unlock()
				login.Close()
				return
			}
			op.login = login
			op.status.State = "waiting"
			op.status.URL = login.Prompt.URL
			op.status.Code = login.Prompt.Code
			op.status.ExpiresAt = login.Prompt.ExpiresAt
			c.mu.Unlock()
			err = login.Complete(ctx, filepath.Join(s.sdkChats.dir, "provider-auth", id), provider, account, func(save func() error) error {
				c.mu.Lock()
				if c.operations[id] != op || op.status.State != "waiting" || ctx.Err() != nil {
					c.mu.Unlock()
					return context.Canceled
				}
				op.status.State = "saving"
				op.status.URL = ""
				op.status.Code = ""
				c.mu.Unlock()
				return save()
			})
		}
		c.mu.Lock()
		if c.operations[id] == op && op.status.State != "cancelled" {
			op.status.URL = ""
			op.status.Code = ""
			if err == nil {
				op.status.State = "signed-in"
			} else if errors.Is(err, context.Canceled) {
				op.status.State = "cancelled"
			} else if errors.Is(err, context.DeadlineExceeded) {
				op.status.State = "expired"
			} else {
				op.status.State = "failed"
			}
		}
		c.mu.Unlock()
		s.sdkChats.reads.invalidate()
		if err == nil {
			s.reconcileLibraryAgent("crush", true)
		}
	}()
}
func (c *providerAuthController) disconnect(s *Server, id, provider, account, ref string) {
	c.mu.Lock()
	old := c.operations[id]
	if old != nil && old.status.ClientRef == ref {
		c.mu.Unlock()
		return
	}
	if old != nil && (old.status.State == "starting" || old.status.State == "waiting") {
		old.status.State = "cancelled"
		old.cancel()
		if old.login != nil {
			old.login.Close()
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	op := &providerAuthOperation{status: providerAuthStatus{Provider: id, ClientRef: ref, State: "disconnecting"}, cancel: cancel, done: make(chan struct{})}
	c.operations[id] = op
	c.mu.Unlock()
	go func() {
		defer cancel()
		defer close(op.done)
		if old != nil {
			select {
			case <-old.done:
			case <-ctx.Done():
				c.mu.Lock()
				op.status.State = "failed"
				c.mu.Unlock()
				return
			}
		}
		err := crush.ClearAccount(ctx, filepath.Join(s.sdkChats.dir, "provider-auth", id), provider, account)
		c.mu.Lock()
		if c.operations[id] == op {
			if err == nil {
				op.status.State = "disconnected"
			} else {
				op.status.State = "failed"
			}
		}
		c.mu.Unlock()
		s.sdkChats.reads.invalidate()
	}()
}
func (s *Server) prepareNativeAPIKey(ctx context.Context, id string) error {
	if !nativeProviderOnly() || s.providerAuth == nil {
		return nil
	}
	c := s.providerAuth
	c.mu.Lock()
	old := c.operations[id]
	if old != nil && (old.status.State == "starting" || old.status.State == "waiting") {
		old.status.State = "cancelled"
		old.cancel()
		if old.login != nil {
			old.login.Close()
		}
	}
	c.mu.Unlock()
	if old != nil {
		select {
		case <-old.done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return crush.ClearSubscription(ctx, filepath.Join(s.sdkChats.dir, "provider-auth"), id)
}

func (c *providerAuthController) close() {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, op := range c.operations {
		op.cancel()
		if op.login != nil {
			op.login.Close()
		}
	}
}
