package agentproc

import (
	"fmt"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

func runtimeEnvironment(pid int) ([]byte, error) { return unix.SysctlRaw("kern.procargs2", pid) }

// Darwin proc_info's BSD-with-unique-ID record is one kernel snapshot. Its
// process version also binds signals to an incarnation, unlike kill(pid).
// ABI: apple-oss-distributions/xnu bsd/sys/proc_info{,_private}.h.
type darwinBSDUniqueInfo struct {
	Flags, Status, XStatus, PID, PPID, UID, GID, RUID, RGID, SVUID, SVGID, Reserved uint32
	Command                                                                         [16]byte
	Name                                                                            [32]byte
	Files, Group, Jobs, Device, ForegroundGroup                                     uint32
	Nice                                                                            int32
	StartSeconds, StartMicroseconds                                                 uint64
	UUID                                                                            [16]byte
	UniqueID, ParentUniqueID                                                        uint64
	Version, OriginalParentVersion                                                  int32
	Reserved2, Reserved3                                                            uint64
}

func darwinRuntimeInfo(pid int) (darwinBSDUniqueInfo, error) {
	var info darwinBSDUniqueInfo
	const procInfoPIDInfo, procBSDWithUniqueID = 2, 18
	n, _, errno := syscall.Syscall6(syscall.SYS_PROC_INFO, procInfoPIDInfo, uintptr(pid), procBSDWithUniqueID, 0, uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info))
	if errno != 0 {
		return info, errno
	}
	if n != unsafe.Sizeof(info) || info.PID != uint32(pid) {
		return info, fmt.Errorf("incomplete Darwin runtime identity")
	}
	return info, nil
}
func (info darwinBSDUniqueInfo) birth() string {
	// UniqueID survives exec; Version changes on exec and is used only by signals.
	return fmt.Sprintf("%d", info.UniqueID)
}
func runtimeParentBirth(pid int) (int, string, error) {
	info, err := darwinRuntimeInfo(pid)
	if err != nil {
		return 0, "", err
	}
	return int(info.PPID), info.birth(), nil
}
func runtimeBirth(pid int) (string, error) {
	_, birth, err := runtimeParentBirth(pid)
	return birth, err
}

func signalRuntimeProcess(pid int, birth string, signal syscall.Signal) (bool, error) {
	info, err := darwinRuntimeInfo(pid)
	if err != nil {
		if processGone(err) {
			return false, nil
		}
		return false, err
	}
	if info.birth() != birth {
		return false, nil
	}
	// proc_signal_with_audittoken's kernel operation finds and retains the target
	// by PID + process version before checking normal caller signal permission.
	// Never fall back to kill(pid), including on systems lacking this operation.
	// See XNU proc_info.c: psignal_by_audit_token / PROC_INFO_CALL_SIGNAL_AUDITTOKEN.
	token := [8]uint32{5: uint32(pid), 7: uint32(info.Version)}
	const procSignalAuditToken = 0x11
	_, _, errno := syscall.Syscall6(syscall.SYS_PROC_INFO, procSignalAuditToken, 0, uintptr(signal), 0, uintptr(unsafe.Pointer(&token)), unsafe.Sizeof(token))
	if errno != 0 {
		if processGone(errno) {
			return false, nil
		}
		return false, fmt.Errorf("identity-bound Darwin signal unavailable: %w", errno)
	}
	return true, nil
}
