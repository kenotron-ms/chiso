package agentproc

import (
	"bytes"
	"errors"
	"os/exec"
	"strings"
	"sync"

	"github.com/google/uuid"
)

const runtimeScopeVariable = "CHISO_RUNTIME_SCOPES"

type runtimeOwnership struct {
	mu         sync.Mutex
	token      string
	rootBirth  string
	known      map[int]string // PID -> process birth identity, including observed descendants.
	incomplete bool           // A failed live census must not become proof of empty ownership after exit.
}

var runtimeOwnerships sync.Map

// IsolateRuntime retains an inherited ownership marker through exec, setsid,
// double-fork and reparenting. Nested runtimes retain their ancestor markers;
// each cleanup still uses only its own unique marker, never a process name.
func IsolateRuntime(cmd *exec.Cmd) {
	Isolate(cmd)
	isolateRuntimeGroup(cmd)
	var env, ancestors []string
	for _, entry := range cmd.Environ() {
		if value, ok := strings.CutPrefix(entry, runtimeScopeVariable+"="); ok {
			for _, token := range strings.Fields(value) {
				if _, err := uuid.Parse(token); err == nil {
					ancestors = append(ancestors, token)
				}
			}
		} else {
			env = append(env, entry)
		}
	}
	if len(ancestors) >= 64 {
		cmd.Err = errors.New("runtime ownership nesting is too deep")
		return
	}
	token := uuid.NewString()
	cmd.Env = append(env, runtimeScopeVariable+"="+strings.Join(append(ancestors, token), " "))
	runtimeOwnerships.Store(cmd, &runtimeOwnership{token: token, known: map[int]string{}})
}

func runtimeOwner(cmd *exec.Cmd) (*runtimeOwnership, error) {
	if value, ok := runtimeOwnerships.Load(cmd); ok {
		return value.(*runtimeOwnership), nil
	}
	// A concurrent watcher may have released an already-clean scope. The immutable
	// command environment still identifies that exact scope for reconciliation.
	for _, entry := range cmd.Env {
		if value, ok := strings.CutPrefix(entry, runtimeScopeVariable+"="); ok {
			tokens := strings.Fields(value)
			if len(tokens) > 0 {
				token := tokens[len(tokens)-1]
				if _, err := uuid.Parse(token); err == nil {
					owner := &runtimeOwnership{token: token, known: map[int]string{}}
					actual, _ := runtimeOwnerships.LoadOrStore(cmd, owner)
					return actual.(*runtimeOwnership), nil
				}
			}
		}
	}
	return nil, errors.New("runtime ownership is unavailable")
}

func hasRuntimeMarker(data []byte, token string) bool {
	for _, field := range bytes.Split(data, []byte{0}) {
		if value, ok := strings.CutPrefix(string(field), runtimeScopeVariable+"="); ok {
			for _, candidate := range strings.Fields(value) {
				if candidate == token {
					return true
				}
			}
		}
	}
	return false
}

// ForgetRuntime is called only after verified cleanup, or a failed Start which
// created no child. The watcher retains ownership when cleanup is incomplete.
func ForgetRuntime(cmd *exec.Cmd) { runtimeOwnerships.Delete(cmd) }
