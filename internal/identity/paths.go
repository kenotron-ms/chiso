// Package identity keeps Chiso and legacy Muxterm processes on one set of files.
package identity

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

// Prepare makes each pair of names refer to the same directory. Existing data
// never moves: an existing legacy directory remains the target. A clean install
// creates the canonical directory and a legacy alias for older helpers/rollback.
// Independent stores are deliberately refused rather than merged or overwritten.
func Prepare() error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	roots := []struct{ base, canonical, legacy string }{
		{xdg("XDG_CONFIG_HOME", filepath.Join(home, ".config")), "chiso", "muxterm"},
		{xdg("XDG_DATA_HOME", filepath.Join(home, ".local", "share")), "chiso", "muxterm"},
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	roots = append(roots, struct{ base, canonical, legacy string }{cache, "chiso", "muxterm"})
	if runtime := os.Getenv("XDG_RUNTIME_DIR"); runtime != "" {
		roots = append(roots, struct{ base, canonical, legacy string }{runtime, "chiso", "muxterm"})
	} else {
		roots = append(roots, struct{ base, canonical, legacy string }{os.TempDir(), fmt.Sprintf("chiso-%d", os.Getuid()), fmt.Sprintf("muxterm-%d", os.Getuid())})
	}
	for _, root := range roots {
		if err := share(root.base, root.canonical, root.legacy); err != nil {
			return err
		}
	}
	return nil
}

func xdg(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func share(base, canonical, legacy string) error {
	if !filepath.IsAbs(base) {
		return fmt.Errorf("Chiso migration requires an absolute XDG root: %q", base)
	}
	if err := os.MkdirAll(base, 0700); err != nil {
		return err
	}
	// Only Chiso migrators need this lock. The exclusive symlink creation below
	// also detects an older executable creating a directory during preparation.
	lock, err := os.OpenFile(filepath.Join(base, "."+canonical+"-identity.lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if info, err := lock.Stat(); err != nil {
		return err
	} else if owner, ok := info.Sys().(*syscall.Stat_t); !ok || int(owner.Uid) != os.Getuid() || !info.Mode().IsRegular() {
		return fmt.Errorf("Chiso migration: unsafe identity lock %s", lock.Name())
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN) //nolint:errcheck
	a, b := filepath.Join(base, canonical), filepath.Join(base, legacy)
	ai, ae := os.Stat(a)
	bi, be := os.Stat(b)
	if ae != nil && !os.IsNotExist(ae) {
		return ae
	}
	if be != nil && !os.IsNotExist(be) {
		return be
	}
	// Dangling aliases are an incomplete/manual migration, not empty state.
	for _, p := range []string{a, b} {
		if li, err := os.Lstat(p); err == nil && li.Mode()&os.ModeSymlink != 0 {
			// In a shared temporary base, target ownership alone does not
			// prevent another UID from replacing its own redirecting alias.
			if owner, ok := li.Sys().(*syscall.Stat_t); !ok || int(owner.Uid) != os.Getuid() {
				return fmt.Errorf("Chiso migration: alias %s is not owned by the current user; repair its ownership before retrying", p)
			}
			if _, err := os.Stat(p); err != nil {
				return fmt.Errorf("Chiso migration: unresolved alias %s: %w; repair its target and retry", p, err)
			}
		}
	}
	for _, info := range []os.FileInfo{ai, bi} {
		if info != nil {
			if owner, ok := info.Sys().(*syscall.Stat_t); !ok || int(owner.Uid) != os.Getuid() {
				return fmt.Errorf("Chiso migration: state directory %s is not owned by the current user", info.Name())
			}
		}
	}
	if ae == nil && !ai.IsDir() {
		return fmt.Errorf("Chiso migration: %s is not a directory", a)
	}
	if be == nil && !bi.IsDir() {
		return fmt.Errorf("Chiso migration: %s is not a directory", b)
	}
	if ae == nil && be == nil {
		if os.SameFile(ai, bi) {
			return nil
		}
		return fmt.Errorf("Chiso migration blocked: %s and %s are independent directories; stop both installations and reconcile them explicitly before retrying (no files changed)", a, b)
	}
	if ae != nil && be != nil {
		if err := os.Mkdir(a, 0700); err != nil && !os.IsExist(err) {
			return err
		}
		ae = nil
	}
	target, alias := canonical, b
	if ae != nil {
		target, alias = legacy, a
	}
	if err := os.Symlink(target, alias); err != nil {
		// Another preparer or legacy process may have won. Never replace it.
		ai, ae := os.Stat(a)
		bi, be := os.Stat(b)
		if ae == nil && be == nil && os.SameFile(ai, bi) {
			return nil
		}
		return fmt.Errorf("Chiso migration: cannot link %s to %s: %w; inspect both paths and retry", alias, target, err)
	}
	return nil
}

// Directory discovers an unmigrated installation without writing anything.
// Prepare must succeed before a writer uses any of the paired roots.
func Directory(base string) string {
	canonical := filepath.Join(base, "chiso")
	if _, err := os.Stat(canonical); os.IsNotExist(err) {
		legacy := filepath.Join(base, "muxterm")
		if _, err := os.Stat(legacy); err == nil {
			return legacy
		}
	}
	return canonical
}
