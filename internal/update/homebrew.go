package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Upgrade the formula owning this running keg, including legacy installations.
// Only trust the brew belonging to the running keg, never a PATH match.
const brewFormula = "kenotron-ms/tap/chiso"

type brewInstall struct {
	prefix  string
	cellar  string
	formula string
}

func (b brewInstall) binary() string {
	return filepath.Join(b.prefix, "opt", b.formula, "bin", "chiso")
}

func (b brewInstall) brew() string { return filepath.Join(b.prefix, "bin", "brew") }

func (b brewInstall) owns(path string) bool {
	keg := filepath.Dir(filepath.Dir(path))
	if filepath.Dir(keg) != filepath.Join(b.cellar, b.formula) || filepath.Base(filepath.Dir(path)) != "bin" {
		return false
	}
	var receipt struct{ Source struct{ Tap string } }
	data, err := os.ReadFile(filepath.Join(keg, "INSTALL_RECEIPT.json"))
	return err == nil && json.Unmarshal(data, &receipt) == nil && receipt.Source.Tap == "kenotron-ms/tap"
}

// A damaged keg must never fall through to the Linux binary replacer.
func runningBrew() (*brewInstall, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	cellar := filepath.Dir(filepath.Dir(filepath.Dir(filepath.Dir(exe))))
	if filepath.Base(cellar) != "Cellar" {
		return nil, nil
	}
	b := &brewInstall{prefix: filepath.Dir(cellar), cellar: cellar, formula: filepath.Base(filepath.Dir(filepath.Dir(filepath.Dir(exe))))}
	if b.formula != "chiso" && b.formula != "muxterm" {
		return nil, errors.New("Unknown Homebrew installation")
	}
	if !b.owns(exe) {
		return nil, errors.New("Cannot verify the Homebrew installation.")
	}
	if info, err := os.Stat(b.brew()); err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
		return nil, errors.New("Homebrew executable unavailable.")
	}
	return b, nil
}

// HomebrewExecutable keeps newly installed services independent of keg versions.
func HomebrewExecutable() string {
	if b, err := runningBrew(); err == nil && b != nil {
		if target, err := filepath.EvalSymlinks(b.binary()); err == nil && b.owns(target) {
			return b.binary()
		}
	}
	return ""
}

// UpgradeHomebrew returns the stable executable and the version actually linked.
// Homebrew may still have an older tap or a newer release than GitHub reported.
func UpgradeHomebrew(ctx context.Context, tag string) (string, string, error) {
	b, err := runningBrew()
	if err != nil {
		return "", "", err
	}
	if b == nil {
		return "", "", errors.New("Homebrew installation unavailable.")
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, b.brew(), "upgrade", "kenotron-ms/tap/"+b.formula)
	cmd.Env = append(os.Environ(), "HOMEBREW_AUTO_UPDATE_SECS=0", "HOMEBREW_NO_INSTALL_CLEANUP=1")
	cmd.WaitDelay = 5 * time.Second
	if err := cmd.Run(); err != nil {
		return "", "", fmt.Errorf("Homebrew upgrade failed (%w). Run brew upgrade %s for details.", err, brewFormula)
	}
	target, err := filepath.EvalSymlinks(b.binary())
	if err != nil || !b.owns(target) {
		return "", "", errors.New("Cannot verify the upgraded Homebrew link.")
	}
	probeCtx, stop := context.WithTimeout(ctx, 15*time.Second)
	defer stop()
	out, err := exec.CommandContext(probeCtx, target, "version").Output()
	fields := strings.Fields(string(out))
	if err != nil || len(fields) < 2 || fields[0] != "chiso" || IsDev(fields[1]) {
		return "", "", errors.New("Cannot verify the Homebrew version.")
	}
	version := strings.TrimPrefix(fields[1], "v")
	if version != strings.TrimPrefix(tag, "v") && !Newer(tag, version) {
		return "", "", fmt.Errorf("Homebrew still reports %s. Run brew update and retry.", version)
	}
	return b.binary(), version, nil
}
