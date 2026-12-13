package agentproc

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"syscall"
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

// Recheck birth identity against the signal handle (a pidfd on supported Linux
// kernels). No process-group or executable-name match authorizes a signal.
func signalRuntimeProcess(pid int, birth string, signal syscall.Signal) (bool, error) {
	process, err := os.FindProcess(pid)
	if err != nil {
		if processGone(err) {
			return false, nil
		}
		return false, err
	}
	defer process.Release()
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
	if err = process.Signal(signal); err != nil {
		if processGone(err) {
			return false, nil
		}
		return false, err
	}
	return true, nil
}
