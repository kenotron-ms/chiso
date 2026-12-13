package agentproc

import (
	"errors"
	"fmt"
	"golang.org/x/sys/unix"
)

func runtimeEnvironment(pid int) ([]byte, error) { return unix.SysctlRaw("kern.procargs2", pid) }
func runtimeParentBirth(pid int) (int, string, error) {
	info, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil {
		// x/sys reports an empty process-info result as EIO. Confirm absence
		// rather than treating a process which exited during the census as an
		// ownership failure (genuine I/O errors still fail cleanup).
		if errors.Is(err, unix.EIO) {
			if raw, readErr := unix.SysctlRaw("kern.proc.pid", pid); readErr == nil && len(raw) == 0 {
				return 0, "", unix.ESRCH
			}
		}
		return 0, "", err
	}
	return int(info.Eproc.Ppid), fmt.Sprintf("%d:%d", info.Proc.P_starttime.Sec, info.Proc.P_starttime.Usec), nil
}

func runtimeBirth(pid int) (string, error) {
	_, birth, err := runtimeParentBirth(pid)
	return birth, err
}
