package deploy

import (
	"fmt"
	"strings"
	"testing"
)

// mockRunner captures commands for verification.
type mockRunner struct {
	commands []struct {
		name string
		args []string
	}
	err error // if set, Run returns this error
}

func (m *mockRunner) Run(name string, args ...string) ([]byte, error) {
	m.commands = append(m.commands, struct {
		name string
		args []string
	}{name, args})
	if m.err != nil && name == "scp" {
		return nil, m.err
	}
	if name == "ssh" && len(args) > 1 && strings.HasPrefix(args[1], "mktemp ") {
		return []byte("/usr/local/bin/.chiso-upload.fixture\n"), nil
	}
	return nil, nil
}

func TestDeploy_SCPsBinary(t *testing.T) {
	mock := &mockRunner{}
	d := &Deployer{runner: mock, binaryPath: "/usr/local/bin/chiso"}

	if err := d.Deploy("root@example.com"); err != nil {
		t.Fatalf("Deploy() error: %v", err)
	}

	// Copy follows allocation of the remote staging path.
	if len(mock.commands) == 0 {
		t.Fatal("no commands executed")
	}
	cmd := mock.commands[1]
	if cmd.name != "scp" {
		t.Fatalf("first command = %q, want scp", cmd.name)
	}
	args := strings.Join(cmd.args, " ")
	if !strings.Contains(args, "/usr/local/bin/chiso") {
		t.Errorf("scp args missing binary path: %v", cmd.args)
	}
	if !strings.Contains(args, "root@example.com:/usr/local/bin/.chiso-upload.fixture") {
		t.Errorf("scp args missing target: %v", cmd.args)
	}
}

func TestDeploy_CreatesSystemdUnit(t *testing.T) {
	mock := &mockRunner{}
	d := &Deployer{runner: mock, binaryPath: "/usr/local/bin/chiso"}

	if err := d.Deploy("root@example.com"); err != nil {
		t.Fatalf("Deploy() error: %v", err)
	}

	found := false
	for _, cmd := range mock.commands {
		if cmd.name == "ssh" {
			args := strings.Join(cmd.args, " ")
			if strings.Contains(args, "/etc/systemd/system/$family.service") && strings.Contains(args, "/etc/systemd/system/") {
				found = true
				break
			}
		}
	}
	if !found {
		t.Error("no ssh command writes muxterm.service to /etc/systemd/system/")
	}
}

func TestDeploy_StartsService(t *testing.T) {
	mock := &mockRunner{}
	d := &Deployer{runner: mock, binaryPath: "/usr/local/bin/chiso"}

	if err := d.Deploy("root@example.com"); err != nil {
		t.Fatalf("Deploy() error: %v", err)
	}

	found := false
	for _, cmd := range mock.commands {
		if cmd.name == "ssh" {
			args := strings.Join(cmd.args, " ")
			if strings.Contains(args, "systemctl") && strings.Contains(args, "enable") {
				found = true
				break
			}
		}
	}
	if !found {
		t.Error("no ssh command with systemctl enable found")
	}
}

func TestDeploy_SCPFailure(t *testing.T) {
	mock := &mockRunner{err: fmt.Errorf("connection refused")}
	d := &Deployer{runner: mock, binaryPath: "/usr/local/bin/chiso"}

	err := d.Deploy("root@example.com")
	if err == nil {
		t.Fatal("Deploy() should fail when scp fails")
	}
	if !strings.Contains(err.Error(), "copy binary") {
		t.Errorf("error = %q, want it to contain 'copy binary'", err.Error())
	}
}

// TestSystemdUnit_CarriesAddrNotSecret is the regression guard for the split
// this unit deliberately makes: --addr STAYS in the deploy unit, no credential
// ever goes in.
//
// --addr stays because a deploy target has no chiso config file at all --
// unlike `chiso install`, which persists the address to the config file and
// renders a bare `serve`. This unit is regenerated wholesale on every deploy
// and nobody hand-edits it, so there is nothing here for an ExecStart value to
// silently discard. Without --addr the remote would fall back to a loopback
// default and be unreachable at the URL this command prints.
//
// The credential is gone because chiso authenticates browser sessions
// through its own login flow; the value this unit used to embed was generated,
// written, and read by nothing.
func TestSystemdUnit_CarriesAddrNotSecret(t *testing.T) {
	addr := "0.0.0.0:8080"
	unit := systemdUnit(addr)

	if !strings.Contains(unit, addr) {
		t.Errorf("unit does not contain addr %q, got:\n%s", addr, unit)
	}
	if !strings.Contains(unit, "chiso serve") {
		t.Errorf("unit does not contain 'chiso serve', got:\n%s", unit)
	}
	if strings.Contains(unit, "--secret") {
		t.Errorf("unit must not carry a credential in ExecStart, got:\n%s", unit)
	}
}
