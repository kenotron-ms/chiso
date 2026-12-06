package identity

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sort"
	"syscall"
	"time"
)

// MigrateState renames offline state into its preferred directories. It keeps
// the runtime directory under the name used by existing socket and hook clients.
func MigrateState() error {
	roots, err := stateRoots()
	if err != nil {
		return err
	}
	// Separate XDG variables can name the same base, including via a symlink.
	locks := make(map[string]stateRoot)
	for _, root := range roots {
		if !filepath.IsAbs(root.base) {
			return fmt.Errorf("Chiso migration requires an absolute XDG root: %q", root.base)
		}
		if err := os.MkdirAll(root.base, 0700); err != nil {
			return err
		}
		resolved, err := filepath.EvalSymlinks(root.base)
		if err != nil {
			return err
		}
		root.base = resolved
		locks[filepath.Join(resolved, root.canonical)] = root
	}
	keys := make([]string, 0, len(locks))
	for key := range locks {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var locked func(int) error
	locked = func(index int) error {
		if index == len(keys) {
			return migrateState(roots)
		}
		return locks[keys[index]].withLock(func() error { return locked(index + 1) })
	}
	return locked(0)
}

func migrateState(roots []stateRoot) error {
	for _, root := range roots {
		if err := root.validate(false); err != nil {
			return err
		}
		if err := root.checkMigrationPaths(); err != nil {
			return err
		}
	}
	runtime := roots[len(roots)-1]
	canonical, legacy := runtime.paths()
	for _, dir := range []string{canonical, legacy} {
		socket := filepath.Join(dir, "sessiond.sock")
		if _, err := os.Lstat(socket); os.IsNotExist(err) {
			continue
		} else if err != nil {
			return err
		}
		conn, err := net.DialTimeout("unix", socket, time.Second)
		if err == nil {
			conn.Close()
			return fmt.Errorf("stop the running session daemon before migrating state: %s", socket)
		}
		if !errors.Is(err, syscall.ECONNREFUSED) {
			return fmt.Errorf("could not verify that the session daemon is stopped: %w", err)
		}
	}
	data := Directory(roots[1].base)
	if _, err := os.Stat(data); err == nil {
		for _, role := range []string{"server", "sessiond"} {
			release, err := lockDataAt(data, role)
			if err != nil {
				return err
			}
			defer release()
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	for _, root := range roots {
		if err := root.move(); err != nil {
			return err
		}
	}
	return nil
}

// Only remove an alias when it points at the sibling directory.
func (root stateRoot) checkMigrationPaths() error {
	canonical, legacy := root.paths()
	for _, pair := range [][2]string{{canonical, legacy}, {legacy, canonical}} {
		info, err := os.Lstat(pair[0])
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink == 0 {
			continue
		}
		target, err := os.Readlink(pair[0])
		if err != nil {
			return err
		}
		if !filepath.IsAbs(target) {
			target = filepath.Join(root.base, target)
		}
		if filepath.Clean(target) != pair[1] {
			return fmt.Errorf("state alias %s points outside its directory pair; reconcile it before migrating", pair[0])
		}
	}
	return nil
}

func (root stateRoot) move() error {
	canonical, legacy := root.paths()
	source, dest := legacy, canonical
	if root.preferred == root.legacy {
		source, dest = canonical, legacy
	}
	for _, path := range []string{source, dest} {
		info, err := os.Lstat(path)
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if err == nil && info.Mode()&os.ModeSymlink != 0 {
			if err := os.Remove(path); err != nil {
				return err
			}
		}
	}
	if _, err := os.Lstat(source); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	if _, err := os.Lstat(dest); err == nil {
		return fmt.Errorf("state destination already exists: %s", dest)
	} else if !os.IsNotExist(err) {
		return err
	}
	return os.Rename(source, dest)
}
