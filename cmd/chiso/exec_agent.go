package main

import (
	"syscall"

	"github.com/kenotron-ms/chiso/internal/agentproc"
)

// Keep the wrapper PID that the pane hooks identify across the final exec.
func execAgent(path string, argv, env []string) error {
	cmd := agentproc.Command(path, argv[1:]...)
	if cmd.Err != nil {
		return cmd.Err
	}
	if cmd.Path == path {
		cmd.Args = argv
	}
	return syscall.Exec(cmd.Path, cmd.Args, env)
}
