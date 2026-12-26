//go:build android

package projectmemory

import "golang.org/x/sys/unix"

// Android app SELinux denies hard links. Keep revision publication atomic and
// preserve the same no-overwrite conflict contract as the desktop link path.
func publishRevision(source, target string) error {
	return unix.Renameat2(unix.AT_FDCWD, source, unix.AT_FDCWD, target, unix.RENAME_NOREPLACE)
}
