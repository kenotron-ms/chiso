// Package agentproc isolates Chiso-managed agent processes from their Linux supervisors.
package agentproc

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/google/uuid"
)

// SliceUnit is installed in both user and system deployments. The slice budget
// is shared by concurrent agents, including their tool and build subprocesses.
const SliceUnit = `[Unit]
Description=Chiso agent workloads

[Slice]
MemoryHigh=20%
MemoryMax=25%
`

const SliceName = "chiso-agents.slice"

// Isolate preserves the caller's stdin, PTY, working directory and environment.
// In scope mode systemd-run execs the target with the same PID. Only children
// launched from Chiso's managed service cgroups need to cross this boundary.
func Isolate(cmd *exec.Cmd) {
	if runtime.GOOS != "linux" || cmd.Err != nil {
		return
	}
	data, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(data), "\n") {
		group, unified := strings.CutPrefix(line, "0::")
		if !unified {
			continue
		}
		owner := filepath.Base(group)
		switch owner {
		case "chiso.service", "muxterm.service", "chiso-sessiond.service", "muxterm-sessiond.service":
		default:
			return
		}
		manager := "--system"
		if strings.Contains(group, "/user@"+strconv.Itoa(os.Getuid())+".service/") {
			manager = "--user"
		}
		// Stop scopes with their owner, after the owner has had a chance to
		// snapshot its panes. Do not expand shell metacharacters in arguments.
		options := []string{manager, "--scope", "--quiet", "--collect",
			"--unit=chiso-agent-" + uuid.NewString() + ".scope",
			"--description=Chiso agent workload", "--slice=" + SliceName,
			"--property=BindsTo=" + owner, "--property=Before=" + owner,
			"--property=OOMPolicy=continue"}
		// Binary-only upgrades may still have older unit files. Bound each
		// scope until the installer provisions the aggregate slice budget.
		if os.Getenv("CHISO_AGENT_SLICE_MANAGED") != "1" {
			options = append(options, "--property=MemoryHigh=20%", "--property=MemoryMax=25%")
		}
		runner, err := exec.LookPath("systemd-run")
		if err != nil {
			cmd.Err = err
			return
		}
		options = append(options, "--", cmd.Path)
		cmd.Path = runner
		cmd.Args = append(append([]string{"systemd-run"}, options...), cmd.Args[1:]...)
		return
	}
}
