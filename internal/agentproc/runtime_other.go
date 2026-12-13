//go:build !linux && !darwin

package agentproc

import (
	"errors"
	"os/exec"
)

func isolateRuntimeGroup(cmd *exec.Cmd) {}
func RuntimeStarted(cmd *exec.Cmd)      {}
func KillRuntimeTree(cmd *exec.Cmd) error {
	return errors.New("owned runtime process-tree recovery is unsupported on this platform")
}

func RememberRuntime(cmd *exec.Cmd) error { return nil }
