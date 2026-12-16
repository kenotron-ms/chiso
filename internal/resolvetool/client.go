// Package resolvetool adapts the canonical Python Smart Tool without copying its
// preparation, pipeline, service transport or receipt logic into Chiso.
package resolvetool

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"syscall"
	"time"
)

//go:embed bridge.py
var bridge string

// Client discovers the app-managed API environment. Python is a legacy operator override.
type Client struct {
	Python string
	// Monitor-only process lease; inherited so a surviving read fences restart.
	ObservationLease *os.File
	// Existing GitHub CLI configuration, selected by the app when its own XDG
	// config is isolated. This references the credential store; no token is copied.
	GitHubConfigDirectory string
	// App-owned policy for a guided binding. This is not part of a canonical
	// request/receipt: enforcement happens only when acquiring network credentials.
	ExpectedAzureAccount    string
	ExpectedBindingIdentity string
}

type Request struct {
	Capability        string         `json:"capability"`
	StateDirectory    string         `json:"state_directory"`
	BindingsDirectory string         `json:"bindings_directory,omitempty"`
	Service           string         `json:"service,omitempty"`
	Arguments         map[string]any `json:"request"`
}

// Result preserves the complete library response, including exact pending input,
// service-bound references and nonzero partial/unknown results. Client completion
// says nothing about hosted lifecycle, retrieval or caller acceptance.
type Result struct {
	Capability     string          `json:"capability"`
	Outcome        string          `json:"outcome"`
	OperationID    string          `json:"operation_id,omitempty"`
	Data           json.RawMessage `json:"data"`
	Evidence       json.RawMessage `json:"evidence,omitempty"`
	Interpretation json.RawMessage `json:"interpretation,omitempty"`
	Issues         json.RawMessage `json:"issues"`
}

// Do not embed bytes.Buffer: its promoted ReadFrom bypasses the capped Write
// when os/exec copies subprocess stdout through io.Copy.
type cappedBuffer struct{ buffer bytes.Buffer }

func (b *cappedBuffer) Bytes() []byte { return b.buffer.Bytes() }

func (b *cappedBuffer) Write(p []byte) (int, error) {
	if b.buffer.Len()+len(p) > 8<<20 {
		return 0, errors.New("Resolve result exceeds 8 MiB")
	}
	return b.buffer.Write(p)
}

// Invoke performs one library call. A caller must durably retain its operation
// identity and inspect its original receipt after any lost acknowledgement.
// This adapter never retries, changes targets or runs implementation locally.
func (c Client) Invoke(ctx context.Context, request Request) (Result, error) {
	var result Result
	if request.Capability == "install-client" {
		return c.bootstrap(ctx)
	}
	if request.Capability == "" || request.Capability != "readiness" && request.StateDirectory == "" {
		return result, errors.New("Resolve capability and private state directory are required")
	}
	input, err := json.Marshal(struct {
		Request
		ExpectedAccount string `json:"expected_account,omitempty"`
		ExpectedBinding string `json:"expected_binding,omitempty"`
	}{request, c.ExpectedAzureAccount, c.ExpectedBindingIdentity})
	if err != nil {
		return result, err
	}
	python := c.python()
	if _, err := exec.LookPath(python); err != nil {
		return Result{Capability: request.Capability, Outcome: "failed", Data: json.RawMessage(`{}`), Issues: json.RawMessage(`[{"code":"python_missing","message":"Install the Resolve client in Sandboxes."}]`)}, nil
	}
	cmd := exec.CommandContext(ctx, python, "-c", bridge)
	if request.Capability == "monitor" {
		if c.ObservationLease != nil {
			cmd.ExtraFiles = []*os.File{c.ObservationLease}
		}
		cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		cmd.Cancel = func() error {
			if cmd.Process == nil {
				return nil
			}
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		}
		cmd.WaitDelay = 2 * time.Second
	}
	cmd.Stdin = bytes.NewReader(input)
	var output cappedBuffer
	cmd.Stdout = &output
	// Third-party tracebacks can contain input or credential material.
	cmd.Stderr = io.Discard
	runErr := cmd.Run()
	if ctx.Err() != nil {
		return result, fmt.Errorf("Resolve observation interrupted; inspect the original receipt before retrying: %w", ctx.Err())
	}
	if err := json.Unmarshal(output.Bytes(), &result); err != nil {
		return Result{}, errors.New("Resolve bridge returned no valid acknowledgement; inspect the original receipt before retrying")
	}
	if result.Capability != request.Capability && (request.Capability != "receipt" || result.OperationID != request.Arguments["operation_id"]) {
		return Result{}, errors.New("Resolve bridge returned a different operation; inspect the original receipt")
	}
	exits := map[string]int{"completed": 0, "needs_input": 2, "partial": 3, "failed": 1, "cancelled": 130, "unknown": 4}
	want, valid := exits[result.Outcome]
	actual := 0
	if runErr != nil {
		var exit *exec.ExitError
		if !errors.As(runErr, &exit) {
			return Result{}, errors.New("Resolve Python environment could not be started")
		}
		actual = exit.ExitCode()
	}
	if !valid || actual != want {
		return Result{}, errors.New("Resolve bridge acknowledgement and exit status disagree; inspect the original receipt")
	}
	return result, nil
}
