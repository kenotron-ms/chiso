//go:build !linux && !darwin

package agentproc

import (
	"errors"
	"os/exec"
)

func IsolateRuntime(cmd *exec.Cmd) { Isolate(cmd) }
func KillRuntimeTree(cmd *exec.Cmd) error {
	return errors.New("owned runtime process-tree recovery is unsupported on this platform")
}
