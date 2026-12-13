package agentproc

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

func runtimeEnvironment(pid int) ([]byte, error) {
	return os.ReadFile("/proc/" + strconv.Itoa(pid) + "/environ")
}
func runtimeParentBirth(pid int) (int, string, error) {
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return 0, "", err
	}
	end := strings.LastIndex(string(data), ") ")
	if end < 0 {
		return 0, "", errors.New("invalid runtime process identity")
	}
	fields := strings.Fields(string(data)[end+2:])
	if len(fields) < 20 {
		return 0, "", errors.New("incomplete runtime process identity")
	}
	parent, err := strconv.Atoi(fields[1])
	if err != nil {
		return 0, "", err
	}
	return parent, fields[19], nil
}

func runtimeBirth(pid int) (string, error) {
	_, birth, err := runtimeParentBirth(pid)
	return birth, err
}

// Acquire an identity-bound kernel handle and then recheck the census birth.
// Unsupported or blocked pidfd operations fail closed; never use kill(pid).
func signalRuntimeProcess(pid int, birth string, signal syscall.Signal) (bool, error) {
	fd, err := unix.PidfdOpen(pid, 0)
	if err != nil {
		if processGone(err) {
			return false, nil
		}
		return false, fmt.Errorf("identity-bound Linux signal unavailable: %w", err)
	}
	defer unix.Close(fd)
	current, err := runtimeBirth(pid)
	if err != nil {
		if processGone(err) {
			return false, nil
		}
		return false, err
	}
	if current != birth {
		return false, nil
	}
	if err = unix.PidfdSendSignal(fd, unix.Signal(signal), nil, 0); err != nil {
		if processGone(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}
