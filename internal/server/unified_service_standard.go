//go:build !android_local

package server

import (
	"context"
	"errors"
	"os/exec"
)

const unifiedGuestSupervised = false

func finishUnifiedInstallation(ctx context.Context, bin string, freshInstall bool, run func(*exec.Cmd) error) error {
	if !freshInstall {
		check := exec.CommandContext(ctx, bin, "service", "status", "--wait", "1")
		if run(check) != nil {
			start := exec.CommandContext(ctx, bin, "service", "start")
			if run(start) != nil {
				install := exec.CommandContext(ctx, bin, "service", "install")
				if run(install) != nil {
					return errors.New("Unified is installed, but its background service could not start")
				}
			}
		}
	}
	cmd := exec.CommandContext(ctx, bin, "service", "status", "--wait", "60")
	if runErr := run(cmd); runErr != nil {
		return errors.New("Unified service was installed but did not become ready; check its service status")
	}
	return nil
}
