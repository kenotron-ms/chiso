package main

import (
	"os/exec"
	"syscall"

	"github.com/kenotron-ms/chiso/internal/agentproc"
)

// Keep the wrapper PID that the pane hooks identify across the final exec.
func execAgent(path string, argv, env []string) error {
	cmd := exec.Command(path, argv[1:]...)
	cmd.Args = argv
	agentproc.Isolate(cmd)
	if cmd.Err != nil {
		return cmd.Err
	}
	return syscall.Exec(cmd.Path, cmd.Args, env)
}
