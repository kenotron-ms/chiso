package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

type resolveSignin struct {
	ID                 string `json:"id"`
	State              string `json:"state"`
	Tenant             string `json:"tenant"`
	Audience           string `json:"audience"`
	ConnectionID       string `json:"connectionId,omitempty"`
	ConnectionRevision int    `json:"connectionRevision,omitempty"`
	URL                string `json:"url,omitempty"`
	Code               string `json:"code,omitempty"`
	Message            string `json:"message,omitempty"`
	LoginCompleted     bool   `json:"loginCompleted,omitempty"`
}
type resolveSigninProcess struct {
	id     string
	cancel context.CancelFunc
	done   chan struct{}
}

var resolveSigninMu sync.Mutex
var resolveSigninLive = map[string]resolveSigninProcess{}
var resolveDeviceCode = regexp.MustCompile(`(?i)enter the code ([A-Z0-9]{6,16})`)
var resolveTenant = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9.-]{0,199}$`)

func (h *sdkChatHost) resolveSigninPath(id string) string {
	return filepath.Join(h.dir, "resolve-signin", id+".json")
}
func saveResolveSignin(path string, op resolveSignin) error {
	data, err := json.Marshal(op)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return atomicfile.Write(path, data, 0600)
}

// Only Azure CLI's public device challenge crosses the browser boundary.
// Raw diagnostics and token output are never retained or returned.
type resolveSigninOutput struct {
	path string
	op   *resolveSignin
	tail string
}

func (o *resolveSigninOutput) Write(p []byte) (int, error) {
	resolveSigninMu.Lock()
	defer resolveSigninMu.Unlock()
	o.tail += string(p)
	if len(o.tail) > 4096 {
		o.tail = o.tail[len(o.tail)-4096:]
	}
	if match := resolveDeviceCode.FindStringSubmatch(o.tail); len(match) == 2 && o.op.Code == "" {
		o.op.Code = match[1]
		o.op.URL = "https://microsoft.com/devicelogin"
		o.op.State = "needs_input"
		_ = saveResolveSignin(o.path, *o.op)
	}
	return len(p), nil
}
func (s *Server) cancelResolveSignin() {
	if s.sdkChats == nil {
		return
	}
	resolveSigninMu.Lock()
	live := resolveSigninLive[s.sdkChats.dir]
	resolveSigninMu.Unlock()
	if live.cancel == nil {
		return
	}
	live.cancel()
	select {
	case <-live.done:
	case <-time.After(3 * time.Second):
	}
}
func (h *sdkChatHost) runResolveSignin(ctx context.Context, path string, op resolveSignin, selected *executionConnection, live resolveSigninProcess) {
	defer live.cancel()
	defer close(live.done)
	finish := func(state, message string) {
		resolveSigninMu.Lock()
		defer resolveSigninMu.Unlock()
		if resolveSigninLive[h.dir].id == op.ID {
			delete(resolveSigninLive, h.dir)
		}
		op.State = state
		op.Message = message
		op.Code = ""
		op.URL = ""
		_ = saveResolveSignin(path, op)
	}
	if selected != nil {
		checkCtx, cancel := context.WithTimeout(ctx, 55*time.Second)
		_, issue := h.connectionProjects(checkCtx, *selected)
		cancel()
		if ctx.Err() != nil {
			finish("cancelled", "Sign-in closed")
			return
		}
		// This observes authenticated access; it does not invent login completion.
		if issue == "" {
			finish("reused", "Signed in")
			return
		}
		if issue != "service_auth" && issue != "service_auth_token" && issue != "service_auth_policy" && issue != "service_auth_context" {
			finish("failed", resolveConnectionRecovery(*selected, issue))
			return
		}
	}
	args := []string{"login", "--use-device-code", "--allow-no-subscriptions", "--scope", strings.TrimRight(op.Audience, "/") + "/.default", "--output", "none"}
	if op.Tenant != "" {
		args = append(args, "--tenant", op.Tenant)
	}
	if selected != nil {
		args = append(args, "--subscription", selected.Subscription)
	}
	cmd := exec.CommandContext(ctx, "az", args...)
	// This is an app-managed flow; subscription selection belongs in Settings,
	// not an interactive terminal prompt after the human completes Entra login.
	cmd.Env = append(os.Environ(), "AZURE_CORE_LOGIN_EXPERIENCE_V2=off")
	// az can be a shell wrapper. Cancel only this new login process group,
	// including its child; never sign out or stop a shared app/runtime.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
	}
	cmd.WaitDelay = 2 * time.Second
	cmd.Stdout = io.Discard
	cmd.Stderr = &resolveSigninOutput{path: path, op: &op}
	err := cmd.Run()
	if ctx.Err() != nil {
		finish("cancelled", "Sign-in closed")
		return
	}
	if err != nil {
		finish("failed", "Sign-in not completed")
		return
	}
	op.LoginCompleted = true
	if selected != nil {
		checkCtx, cancel := context.WithTimeout(ctx, 55*time.Second)
		_, issue := h.connectionProjects(checkCtx, *selected)
		cancel()
		if issue != "" {
			finish("failed", resolveConnectionRecovery(*selected, issue))
			return
		}
	}
	finish("completed", "Signed in")
}
func (s *Server) handleResolveSignin(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	h := s.sdkChats
	id := r.PathValue("call")
	if r.Method == http.MethodPost {
		var req struct {
			CallID           string `json:"callId"`
			Tenant           string `json:"tenant"`
			Audience         string `json:"audience"`
			ConnectionID     string `json:"connectionId"`
			ExpectedRevision int    `json:"expectedRevision"`
		}
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
		d.DisallowUnknownFields()
		if d.Decode(&req) != nil || len(req.CallID) != 32 || strings.Trim(req.CallID, "0123456789abcdef") != "" || req.Tenant != "" && !resolveTenant.MatchString(req.Tenant) || req.Audience == "" || len(req.Audience) > 512 || strings.ContainsAny(req.Audience, "\r\n\t ") {
			http.Error(w, "Invalid sign-in", 400)
			return
		}
		id = req.CallID
		path := h.resolveSigninPath(id)
		resolveSigninMu.Lock()
		defer resolveSigninMu.Unlock()
		data, err := os.ReadFile(path)
		if err == nil {
			var prior resolveSignin
			if json.Unmarshal(data, &prior) != nil || prior.Tenant != req.Tenant || prior.Audience != req.Audience || prior.ConnectionID != req.ConnectionID || prior.ConnectionRevision != req.ExpectedRevision {
				http.Error(w, "Sign-in changed; refresh", 409)
				return
			}
			writeSDKJSON(w, 200, prior)
			return
		}
		if !os.IsNotExist(err) {
			http.Error(w, "Sign-in unavailable", 503)
			return
		}
		if resolveSigninLive[h.dir].id != "" {
			http.Error(w, "Sign-in already open", 409)
			return
		}
		if _, err = exec.LookPath("az"); err != nil {
			http.Error(w, "Azure CLI unavailable", 503)
			return
		}
		var selected *executionConnection
		if req.ConnectionID != "" {
			h.mu.Lock()
			rows, readErr := h.readExecutionConnectionsLocked()
			scope, scopeErr := h.accountScope()
			for _, row := range rows {
				if row.ID == req.ConnectionID && row.Scope == scope && !row.Disconnected && row.Revision == req.ExpectedRevision && row.Tenant == req.Tenant && row.Audience == req.Audience {
					copy := row
					selected = &copy
					break
				}
			}
			h.mu.Unlock()
			if readErr != nil || scopeErr != nil || selected == nil {
				http.Error(w, "Connection changed; refresh", 409)
				return
			}
		}
		op := resolveSignin{ID: id, State: "running", Tenant: req.Tenant, Audience: req.Audience, ConnectionID: req.ConnectionID, ConnectionRevision: req.ExpectedRevision}
		if saveResolveSignin(path, op) != nil {
			http.Error(w, "Sign-in unavailable", 503)
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		live := resolveSigninProcess{id: id, cancel: cancel, done: make(chan struct{})}
		resolveSigninLive[h.dir] = live
		go h.runResolveSignin(ctx, path, op, selected, live)
		writeSDKJSON(w, 202, op)
		return
	}
	if len(id) != 32 || strings.Trim(id, "0123456789abcdef") != "" {
		http.NotFound(w, r)
		return
	}
	resolveSigninMu.Lock()
	defer resolveSigninMu.Unlock()
	if r.Method == http.MethodDelete {
		live := resolveSigninLive[h.dir]
		if live.id != id {
			http.Error(w, "Sign-in is no longer open", 409)
			return
		}
		live.cancel()
		writeSDKJSON(w, 202, map[string]string{"id": id, "state": "cancelling"})
		return
	}
	data, err := os.ReadFile(h.resolveSigninPath(id))
	var op resolveSignin
	if err != nil || json.Unmarshal(data, &op) != nil {
		http.NotFound(w, r)
		return
	}
	if (op.State == "running" || op.State == "needs_input") && resolveSigninLive[h.dir].id != id {
		op.State = "interrupted"
		op.Code = ""
		op.URL = ""
		op.Message = "Check your Azure account"
	}
	writeSDKJSON(w, 200, op)
}
