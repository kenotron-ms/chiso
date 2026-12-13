//go:build linux || darwin

package agentproc

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// IsolateRuntime gives this managed runtime its own process group as well as
// the service scope. Terminal/sessiond processes never enter this group.
func IsolateRuntime(cmd *exec.Cmd) {
	Isolate(cmd)
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
}

type runtimeProcess struct {
	pid, parent, group int
	state              string
}

func runtimeProcesses() ([]runtimeProcess, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, "ps", "-axo", "pid=,ppid=,pgid=,stat=").Output()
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
		group, e3 := strconv.Atoi(f[2])
		if e1 != nil || e2 != nil || e3 != nil {
			return nil, errors.New("invalid owned-process observation")
		}
		rows = append(rows, runtimeProcess{pid, parent, group, f[3]})
	}
	return rows, nil
}

// KillRuntimeTree freezes the owned group before discovering child groups.
// Freezing each descendant group closes the spawn/reparent race before killing
// any parent. A group with a leader outside the owned tree is never signaled.
func KillRuntimeTree(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	root := cmd.Process.Pid
	if root <= 1 || cmd.SysProcAttr == nil || !cmd.SysProcAttr.Setpgid {
		return errors.New("runtime has no isolated process group")
	}
	rows, err := runtimeProcesses()
	if err != nil {
		return err
	}
	found := false
	for _, p := range rows {
		if p.pid == root {
			if p.parent != os.Getpid() || p.group != root {
				return errors.New("runtime process ownership changed")
			}
			found = true
		}
	}
	if !found {
		return nil
	}
	groups := map[int]bool{root: true}
	killed := false
	defer func() {
		if !killed {
			for group := range groups {
				_ = syscall.Kill(-group, syscall.SIGCONT)
			}
		}
	}()
	if err = syscall.Kill(-root, syscall.SIGSTOP); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	stable := false
	for pass := 0; pass < 16; pass++ {
		rows, err = runtimeProcesses()
		if err != nil {
			return err
		}
		owned := map[int]bool{root: true}
		for _, p := range rows {
			if groups[p.group] {
				owned[p.pid] = true
			}
		}
		for changed := true; changed; {
			changed = false
			for _, p := range rows {
				if owned[p.parent] && !owned[p.pid] {
					owned[p.pid] = true
					changed = true
				}
			}
		}
		added := false
		for _, p := range rows {
			if !owned[p.pid] || groups[p.group] {
				continue
			}
			if p.group <= 1 || !owned[p.group] {
				return errors.New("runtime descendant left its owned process groups")
			}
			if err = syscall.Kill(-p.group, syscall.SIGSTOP); err != nil && !errors.Is(err, syscall.ESRCH) {
				return err
			}
			groups[p.group] = true
			added = true
		}
		if !added {
			stable = true
			break
		}
	}
	if !stable {
		return errors.New("runtime process tree did not stabilize")
	}
	// Keep the root frozen until its child groups have been terminated.
	for group := range groups {
		if group != root {
			if err = syscall.Kill(-group, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
				return err
			}
		}
	}
	if err = syscall.Kill(-root, syscall.SIGKILL); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	killed = true
	deadline := time.Now().Add(5 * time.Second)
	for {
		rows, err = runtimeProcesses()
		if err != nil {
			return err
		}
		live := false
		for _, p := range rows {
			if groups[p.group] && !strings.HasPrefix(p.state, "Z") {
				live = true
			}
		}
		if !live {
			return nil
		}
		if time.Now().After(deadline) {
			return errors.New("owned runtime processes have not exited")
		}
		time.Sleep(25 * time.Millisecond)
	}
}
