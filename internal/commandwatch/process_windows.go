package commandwatch

import "os/exec"

func configureProcess(cmd *exec.Cmd) { /* CommandContext kills the observer on Windows. */ }

func cleanupProcess(cmd *exec.Cmd) {}
