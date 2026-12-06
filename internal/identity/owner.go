package identity

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

// LockData fences two new processes of the same role even if they were given
// different runtime roots. The lock follows directory aliases and is held for
// the process lifetime. It must be taken before opening stores or snapshots.
func LockData(role string) (func(), error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	root := Directory(xdg("XDG_DATA_HOME", filepath.Join(home, ".local", "share")))
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	return lockDataAt(root, role)
}

func lockDataAt(root, role string) (func(), error) {
	file, err := os.OpenFile(filepath.Join(root, "."+role+".owner.lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		file.Close()
		return nil, fmt.Errorf("Chiso %s data already has an owner at %s: %w", role, root, err)
	}
	return func() { _ = syscall.Flock(int(file.Fd()), syscall.LOCK_UN); _ = file.Close() }, nil
}
