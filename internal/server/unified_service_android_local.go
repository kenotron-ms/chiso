//go:build android_local

package server

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

const unifiedGuestSupervised = true

func finishUnifiedInstallation(ctx context.Context, _ string, _ bool, _ func(*exec.Cmd) error) error {
	// PID 1 owns the foreground host and restarts it with the private guest.
	// Keep the request on the persistent disk; never create a systemd unit.
	dir := unifiedSettingsDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if err := atomicfile.Write(filepath.Join(dir, "local-host-requested"), []byte("local\n"), 0600); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		check, cancelCheck := context.WithTimeout(ctx, 3*time.Second)
		ready := unifiedConnectionAvailable(check)
		cancelCheck()
		if ready {
			return nil
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return errors.New("Unified is installed, but its local host did not become ready; check the installation details")
		}
	}
}
