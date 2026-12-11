package server

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Keep npm as the installer, including its registry/auth/proxy configuration.
// Back up only the verified managed package and command link before mutation.
// A failed or cancelled installer gets one local restore, never another install.
func installValidatedCodexNPM(ctx context.Context, executable string, target codexUpdateTarget) error {
	output, err := codexNPMOutput(ctx, "prefix", "-g")
	if err != nil {
		return err
	}
	prefix := strings.TrimSpace(string(output))
	if !filepath.IsAbs(prefix) {
		return codexUpdateFailure("npm returned an invalid global prefix")
	}
	packageDir := filepath.Join(prefix, "lib", "node_modules", "@openai", "codex")
	command := filepath.Join(prefix, "bin", "codex")
	actual, err := filepath.EvalSymlinks(executable)
	if err != nil {
		return codexUpdateFailure("the installed command could not be resolved")
	}
	managed, err := filepath.EvalSymlinks(packageDir)
	if err != nil {
		return codexUpdateFailure("npm's selected global prefix does not contain this installation")
	}
	relative, err := filepath.Rel(managed, actual)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(os.PathSeparator)) {
		return codexUpdateFailure("npm's selected global prefix belongs to a different installation")
	}
	link, err := os.Readlink(command)
	if err != nil {
		return codexUpdateFailure("npm's codex command is not a managed symbolic link")
	}
	resolvedCommand, err := filepath.EvalSymlinks(command)
	if err != nil || resolvedCommand != actual {
		return codexUpdateFailure("npm's codex command does not match the selected executable")
	}
	info, err := os.Lstat(packageDir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return codexUpdateFailure("the npm package directory is not safe to preserve")
	}
	backup, err := os.MkdirTemp(filepath.Dir(packageDir), ".chiso-codex-recovery-")
	if err != nil {
		return codexUpdateFailure("the working npm package could not be backed up")
	}
	saved := filepath.Join(backup, "codex")
	if err = copyCodexPackage(packageDir, saved); err != nil {
		_ = os.RemoveAll(backup)
		return codexUpdateFailure("the working npm package could not be backed up")
	}
	// The snapshot is complete before npm can remove or replace any files.
	installErr := runAgentInstaller(ctx, "npm", []string{"install", "-g", "@openai/codex@" + target.Version}, nil)
	if installErr == nil {
		version, probeErr := cachedCodexVersion(ctx, command)
		if probeErr != nil || codexReleaseVersion(version) != codexReleaseVersion(target.Version) {
			installErr = fmt.Errorf("npm completed but the selected Codex version could not be confirmed")
		}
	}
	if installErr == nil {
		_ = os.RemoveAll(backup)
		return nil
	}
	if err = os.RemoveAll(packageDir); err == nil {
		err = os.Rename(saved, packageDir)
	}
	if err == nil {
		// Remove only the codex directory entry, never follow a replacement link.
		err = os.Remove(command)
		if os.IsNotExist(err) {
			err = nil
		}
		if err == nil {
			err = os.Symlink(link, command)
		}
	}
	if err != nil {
		return fmt.Errorf("Codex update failed and automatic recovery could not finish; preserve %s and restore its codex package and command link locally: %w", backup, err)
	}
	_ = os.RemoveAll(backup)
	return fmt.Errorf("Codex update failed; the previous package and command link were restored. Check the setup output before refreshing or retrying: %w", installErr)
}
func copyCodexPackage(source, destination string) error {
	return filepath.WalkDir(source, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		relative, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		target := filepath.Join(destination, relative)
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return os.Mkdir(target, info.Mode().Perm())
		}
		if info.Mode()&os.ModeSymlink != 0 {
			link, err := os.Readlink(path)
			if err != nil {
				return err
			}
			return os.Symlink(link, target)
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("unsupported file in npm package")
		}
		input, err := os.Open(path)
		if err != nil {
			return err
		}
		defer input.Close()
		output, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, info.Mode().Perm())
		if err != nil {
			return err
		}
		_, err = io.Copy(output, input)
		closeErr := output.Close()
		if err != nil {
			return err
		}
		return closeErr
	})
}
