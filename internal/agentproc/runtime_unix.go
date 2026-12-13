//go:build linux || darwin

package agentproc

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func isolateRuntimeGroup(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
}

func RuntimeStarted(cmd *exec.Cmd) {
	if cmd.Process == nil {
		return
	}
	owner, err := runtimeOwner(cmd)
	if err != nil {
		return
	}
	owner.mu.Lock()
	defer owner.mu.Unlock()
	if birth, err := runtimeBirth(cmd.Process.Pid); err == nil {
		owner.known[cmd.Process.Pid] = birth
		owner.rootBirth = birth
	}
}

type runtimeProcess struct {
	pid, parent, uid int
	state            string
}

func runtimeProcesses() ([]runtimeProcess, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, "ps", "-axo", "pid=,ppid=,uid=,stat=").Output()
	if err != nil {
		return nil, fmt.Errorf("inspect owned runtime processes: %w", err)
	}
	var rows []runtimeProcess
	for _, line := range strings.Split(string(data), "\n") {
		f := strings.Fields(line)
		if len(f) != 4 {
			continue
		}
		pid, e1 := strconv.Atoi(f[0])
		parent, e2 := strconv.Atoi(f[1])
		uid, e3 := strconv.Atoi(f[2])
		if e1 != nil || e2 != nil || e3 != nil {
			return nil, errors.New("invalid owned-process observation")
		}
		rows = append(rows, runtimeProcess{pid, parent, uid, f[3]})
	}
	self := false
	for _, row := range rows {
		if row.pid == os.Getpid() {
			self = true
			break
		}
	}
	if !self {
		return nil, errors.New("incomplete runtime process table")
	}
	return rows, nil
}
func processGone(err error) bool {
	return errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrProcessDone) || errors.Is(err, syscall.ESRCH)
}

func (owner *runtimeOwnership) members(rows []runtimeProcess) (map[int]string, error) {
	owned := map[int]string{}
	for _, p := range rows {
		if p.pid <= 1 || strings.HasPrefix(p.state, "Z") {
			continue
		}
		before, err := runtimeBirth(p.pid)
		if err != nil {
			if known := owner.known[p.pid]; known != "" && !processGone(err) {
				return nil, err
			}
			continue
		}
		if owner.known[p.pid] == before {
			owned[p.pid] = before
			continue
		}
		if p.uid != os.Getuid() {
			continue
		}
		data, err := runtimeEnvironment(p.pid)
		if err != nil {
			continue
		}
		marked := hasRuntimeMarker(data, owner.token)
		after, err := runtimeBirth(p.pid)
		if marked && err == nil && before == after {
			owned[p.pid] = before
			owner.known[p.pid] = before
		}
	}
	// Current parent links supplement lifetime markers for helpers which filter
	// their environment. Never infer ownership from a reused parent PID.
	for changed := true; changed; {
		changed = false
		for _, p := range rows {
			if p.pid <= 1 || owned[p.pid] != "" || owned[p.parent] == "" || strings.HasPrefix(p.state, "Z") {
				continue
			}
			parent, birth, err := runtimeParentBirth(p.pid)
			if err != nil {
				if processGone(err) {
					continue
				}
				return nil, err
			}
			// Parent and birth come from one current kernel record. A stale ps
			// parent link must never be paired with a reused child's new birth.
			if parent != p.parent || owned[parent] == "" {
				continue
			}
			parentBirth, err := runtimeBirth(parent)
			if err != nil || parentBirth != owned[parent] {
				continue
			}
			owned[p.pid] = birth
			owner.known[p.pid] = birth
			changed = true
		}
	}
	return owned, nil
}

// RememberRuntime records live native controllers at successful protocol
// boundaries. Their birth identities remain owned if the OS hides their
// environment or reparents them after the shared controller later exits.
func RememberRuntime(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	owner, err := runtimeOwner(cmd)
	if err != nil {
		return err
	}
	owner.mu.Lock()
	defer owner.mu.Unlock()
	rows, err := runtimeProcesses()
	if err != nil {
		owner.incomplete = true
		return err
	}
	if _, err = owner.members(rows); err != nil {
		owner.incomplete = true
		return err
	}
	for _, row := range rows {
		if row.pid == cmd.Process.Pid && !strings.HasPrefix(row.state, "Z") {
			if birth, err := runtimeBirth(row.pid); err == nil && birth == owner.rootBirth {
				owner.incomplete = false
			}
		}
	}
	return nil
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

// KillRuntimeTree tracks membership independently of leader lifetime and current
// parent links. Freeze every observed member before killing, then re-enumerate
// the lifetime marker until no live member remains. It also works after Wait.
func KillRuntimeTree(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	owner, err := runtimeOwner(cmd)
	if err != nil {
		return err
	}
	owner.mu.Lock()
	defer owner.mu.Unlock()
	stopped := map[int]string{}
	defer func() {
		for pid, birth := range stopped {
			_, _ = signalRuntimeProcess(pid, birth, syscall.SIGCONT)
		}
	}()
	rootWasLive := false
	if rows, err := runtimeProcesses(); err == nil {
		for _, row := range rows {
			if row.pid == cmd.Process.Pid && !strings.HasPrefix(row.state, "Z") {
				if birth, err := runtimeBirth(row.pid); err == nil && birth == owner.rootBirth {
					rootWasLive = true
				}
			}
		}
	} else {
		return err
	}
	stable := false
	for pass := 0; pass < 16; pass++ {
		rows, err := runtimeProcesses()
		if err != nil {
			return err
		}
		members, err := owner.members(rows)
		if err != nil {
			return err
		}
		added := false
		// Pause the runtime leader first when it still exists; orphan discovery does
		// not depend on finding it, nor on its process group remaining populated.
		pids := make([]int, 0, len(members))
		for pid := range members {
			pids = append(pids, pid)
		}
		sort.Slice(pids, func(i, j int) bool {
			if pids[i] == cmd.Process.Pid {
				return true
			}
			if pids[j] == cmd.Process.Pid {
				return false
			}
			return pids[i] < pids[j]
		})
		for _, pid := range pids {
			birth := members[pid]
			if stopped[pid] == birth {
				continue
			}
			live, err := signalRuntimeProcess(pid, birth, syscall.SIGSTOP)
			if err != nil {
				return err
			}
			if live {
				stopped[pid] = birth
				added = true
			}
		}
		if !added {
			stable = true
			break
		}
	}
	if !stable {
		return errors.New("runtime ownership did not stabilize")
	}
	pids := make([]int, 0, len(stopped))
	for pid := range stopped {
		pids = append(pids, pid)
	}
	sort.Sort(sort.Reverse(sort.IntSlice(pids)))
	for _, pid := range pids {
		if _, err := signalRuntimeProcess(pid, stopped[pid], syscall.SIGKILL); err != nil {
			return err
		}
		delete(stopped, pid)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		rows, err := runtimeProcesses()
		if err != nil {
			return err
		}
		members, err := owner.members(rows)
		if err != nil {
			return err
		}
		if len(members) == 0 {
			if owner.incomplete && !rootWasLive {
				return errors.New("runtime ownership could not be verified before its controller exited")
			}
			owner.incomplete = false
			return nil
		}
		if time.Now().After(deadline) {
			return errors.New("owned runtime processes have not exited")
		}
		time.Sleep(25 * time.Millisecond)
	}
}
