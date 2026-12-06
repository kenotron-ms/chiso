// Package identity keeps Chiso and legacy processes on one set of files.
package identity

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

type stateRoot struct {
	base, canonical, legacy, preferred string
}

// Prepare validates existing state and creates one physical directory per root.
func Prepare() error {
	roots, err := stateRoots()
	if err != nil {
		return err
	}
	for _, root := range roots {
		if err := root.withLock(root.prepare); err != nil {
			return err
		}
	}
	return nil
}

func stateRoots() ([]stateRoot, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return nil, err
	}
	runtime, canonical, legacy := runtimeRoot()
	return []stateRoot{
		{xdg("XDG_CONFIG_HOME", filepath.Join(home, ".config")), "chiso", "muxterm", "chiso"},
		{xdg("XDG_DATA_HOME", filepath.Join(home, ".local", "share")), "chiso", "muxterm", "chiso"},
		{cache, "chiso", "muxterm", "chiso"},
		{runtime, canonical, legacy, legacy},
	}, nil
}

func xdg(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func (root stateRoot) withLock(work func() error) error {
	base, canonical := root.base, root.canonical
	if !filepath.IsAbs(base) {
		return fmt.Errorf("Chiso migration requires an absolute XDG root: %q", base)
	}
	if err := os.MkdirAll(base, 0700); err != nil {
		return err
	}
	// Serialize preparation across Chiso processes.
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
	return work()
}

func (root stateRoot) prepare() error {
	return root.validate(true)
}

func (root stateRoot) validate(create bool) error {
	a, b := root.paths()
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
	if create && ae != nil && be != nil {
		dir := filepath.Join(root.base, root.preferred)
		if err := os.Mkdir(dir, 0700); err != nil {
			if !os.IsExist(err) {
				return err
			}
			// An older process may have created the legacy directory.
			info, statErr := os.Lstat(dir)
			if statErr != nil {
				return statErr
			}
			if owner, ok := info.Sys().(*syscall.Stat_t); !ok || int(owner.Uid) != os.Getuid() || !info.IsDir() {
				return fmt.Errorf("Chiso migration: unsafe state directory %s", dir)
			}
		}
	}
	return nil
}

func (root stateRoot) paths() (canonical, legacy string) {
	return filepath.Join(root.base, root.canonical), filepath.Join(root.base, root.legacy)
}

// Directory prefers a real Chiso directory and discovers legacy state in place.
func Directory(base string) string {
	canonical := filepath.Join(base, "chiso")
	legacy := filepath.Join(base, "muxterm")
	if info, err := os.Lstat(canonical); err == nil && info.IsDir() {
		return canonical
	}
	if _, err := os.Stat(legacy); err == nil {
		return legacy
	}
	return canonical
}

// RuntimeDirectory keeps the historical socket path when it exists, including
// existing installs with a legacy alias. It also discovers a Chiso-only root.
func RuntimeDirectory() string {
	base, canonical, legacy := runtimeRoot()
	legacyPath := filepath.Join(base, legacy)
	if _, err := os.Stat(legacyPath); os.IsNotExist(err) {
		canonicalPath := filepath.Join(base, canonical)
		if _, err := os.Stat(canonicalPath); err == nil {
			return canonicalPath
		}
	}
	return legacyPath
}

func runtimeRoot() (base, canonical, legacy string) {
	if base := os.Getenv("XDG_RUNTIME_DIR"); base != "" {
		return base, "chiso", "muxterm"
	}
	return os.TempDir(), fmt.Sprintf("chiso-%d", os.Getuid()), fmt.Sprintf("muxterm-%d", os.Getuid())
}
