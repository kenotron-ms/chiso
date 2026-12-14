// Package dockersandbox owns bounded Docker resources, never a model goal loop.
// Native execution belongs to the selected harness inside the pinned image.
package dockersandbox

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/kenotron-ms/chiso/internal/agentproc"
	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

type Config struct {
	Context    string `json:"context"`
	DaemonID   string `json:"daemonId"`
	Image      string `json:"image"`
	Network    string `json:"network"`
	Credential string `json:"credential"`
	MemoryMB   int    `json:"memoryMB"`
	CPUs       int    `json:"cpus"`
	PIDs       int    `json:"pids"`
	Seconds    int    `json:"seconds"`
}

var imageID = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
var revisionID = regexp.MustCompile(`^[0-9a-f]{40}$`)
var contextName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$`)

func (c Config) Validate() error {
	if !contextName.MatchString(c.Context) || c.DaemonID == "" || !imageID.MatchString(c.Image) {
		return errors.New("Choose an existing engine and pinned image")
	}
	if c.Network != "none" && c.Network != "egress" {
		return errors.New("Choose a network policy")
	}
	if c.Credential != "codex-api-key" {
		return errors.New("Choose the Codex API credential")
	}
	if c.MemoryMB < 512 || c.MemoryMB > 4096 || c.CPUs < 1 || c.CPUs > 4 || c.PIDs < 64 || c.PIDs > 512 || c.Seconds < 30 || c.Seconds > 1800 {
		return errors.New("Choose bounded container limits")
	}
	return nil
}

// Environment does not carry inherited Docker endpoint/TLS overrides. The saved
// context selects the engine; no fallback to another context or host is allowed.
func command(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "docker", append([]string{"--context", name}, args...)...)
	for _, e := range os.Environ() {
		if !strings.HasPrefix(e, "DOCKER_") {
			cmd.Env = append(cmd.Env, e)
		}
	}
	agentproc.Isolate(cmd)
	return cmd
}
func output(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := command(ctx, name, args...)
	// CLI diagnostics can contain endpoints. Return bounded errors to the caller,
	// not inherited process output or credential material.
	var out limitedBuffer
	cmd.Stdout = &out
	var diagnostics limitedBuffer
	cmd.Stderr = &diagnostics
	err := cmd.Run()
	if err != nil {
		return nil, fmt.Errorf("Docker %s unavailable", args[0])
	}
	if out.overflow {
		return nil, errors.New("Docker response exceeds limit")
	}
	return out.Bytes(), nil
}

type limitedBuffer struct {
	bytes.Buffer
	overflow bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if b.Len()+n > 12<<20 {
		b.overflow = true
		return n, nil
	}
	_, _ = b.Buffer.Write(p)
	return n, nil
}

func Engine(ctx context.Context, name string) (string, error) {
	if !contextName.MatchString(name) {
		return "", errors.New("Choose an existing Docker context")
	}
	// Remote TLS/SSH engines need a separately qualified transport/credential
	// contract. Do not silently reinterpret a local path on a remote daemon.
	raw, err := output(ctx, name, "context", "inspect", name, "--format", "{{json .Endpoints.docker}}")
	var endpoint struct{ Host string }
	if err != nil || json.Unmarshal(raw, &endpoint) != nil || !strings.HasPrefix(endpoint.Host, "unix:///") {
		return "", errors.New("Choose a local Docker engine")
	}
	raw, err = output(ctx, name, "info", "--format", "{{.ID}}")
	if err != nil || len(bytes.TrimSpace(raw)) == 0 {
		return "", errors.New("Docker daemon unavailable")
	}
	return strings.TrimSpace(string(raw)), nil
}
func PinImage(ctx context.Context, name, image string) (string, error) {
	if image == "" || strings.HasPrefix(image, "-") || len(image) > 300 {
		return "", errors.New("Choose an existing worker image")
	}
	raw, err := output(ctx, name, "image", "inspect", image, "--format", "{{.Id}}")
	pin := strings.TrimSpace(string(raw))
	if err != nil || !imageID.MatchString(pin) {
		return "", errors.New("Worker image unavailable")
	}
	return pin, nil
}
func (c Config) Check(ctx context.Context) error {
	if err := c.Validate(); err != nil {
		return err
	}
	id, err := Engine(ctx, c.Context)
	if err != nil {
		return err
	}
	if id != c.DaemonID {
		return errors.New("Docker engine changed")
	}
	pin, err := PinImage(ctx, c.Context, c.Image)
	if err != nil || pin != c.Image {
		return errors.New("Worker image unavailable")
	}
	// Readiness is a bounded real native-method probe, without credentials, source,
	// host mounts, a network, persistent volumes or a model request.
	sum := sha256.Sum256([]byte(c.DaemonID + c.Image + fmt.Sprint(time.Now().UnixNano())))
	name := fmt.Sprintf("chiso-check-%x", sum[:10])
	_, err = output(ctx, c.Context, "run", "--pull=never", "--rm", "--name", name, "--label", "ms.chiso.readiness=true", "--label", "ms.chiso.owner=Chiso Sandboxes readiness", "--label", "ms.chiso.cleanup=docker --context "+c.Context+" rm -f "+name, "--network", "none", "--read-only", "--tmpfs", "/state:uid=1001,gid=1001,size=64m", "--tmpfs", "/tmp:uid=1001,gid=1001,size=64m", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "512m", "--cpus", "1", c.Image, "--check")
	// Even a timed-out client can leave its container alive. Reconcile and remove
	// the exact probe, then verify absence before calling readiness successful.
	cleanCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_, _ = output(cleanCtx, c.Context, "rm", "-f", name)
	raw, listErr := output(cleanCtx, c.Context, "ps", "-aq", "--filter", "name=^/"+name+"$")
	if listErr != nil || len(bytes.TrimSpace(raw)) > 0 {
		return fmt.Errorf("Clean readiness container %s", name)
	}
	if err != nil {
		return errors.New("Native goal capability unavailable")
	}
	return nil
}

type Request struct {
	OperationID string   `json:"operationId"`
	Owner       string   `json:"owner"`
	Config      Config   `json:"config"`
	Goal        string   `json:"goal"`
	Repository  string   `json:"repository"`
	Revision    string   `json:"revision"`
	Outputs     []string `json:"outputs"`
	Model       string   `json:"model"`
	Effort      string   `json:"effort"`
}
type Run struct {
	Lifecycle       string            `json:"lifecycle,omitempty"`
	ExitCode        *int              `json:"exitCode,omitempty"`
	ReportedPhase   string            `json:"reportedPhase,omitempty"`
	ReportedOutcome string            `json:"reportedOutcome,omitempty"`
	Questions       json.RawMessage   `json:"questions,omitempty"`
	PendingResource string            `json:"pendingResource,omitempty"`
	Request         Request           `json:"request"`
	Digest          string            `json:"digest"`
	Name            string            `json:"name"`
	ContainerID     string            `json:"containerId,omitempty"`
	Phase           string            `json:"phase"`
	StartAttempted  bool              `json:"startAttempted"`
	NativeID        string            `json:"nativeId,omitempty"`
	NativeState     string            `json:"nativeState,omitempty"`
	ReceivedPath    string            `json:"receivedPath,omitempty"`
	Files           map[string]string `json:"files,omitempty"`
	Cleaned         bool              `json:"cleaned"`
	RetainedOwner   string            `json:"retainedOwner,omitempty"`
	CleanupAction   string            `json:"cleanupAction,omitempty"`
	Reason          string            `json:"reason,omitempty"`
	CreatedAt       time.Time         `json:"createdAt"`
}

func validOutput(s string) bool {
	return s != "" && s != "." && len(s) < 240 && !filepath.IsAbs(s) && filepath.Clean(s) == s && !strings.HasPrefix(s, "..") && !strings.ContainsAny(s, "\\\r\n\x00")
}
func (r Request) Validate() error {
	if err := r.Config.Validate(); err != nil {
		return err
	}
	if len(r.OperationID) == 0 || len(r.OperationID) > 200 || r.Owner == "" || len(r.Goal) == 0 || len(r.Goal) > 64<<10 || !revisionID.MatchString(r.Revision) || !filepath.IsAbs(r.Repository) || r.Model == "" || len(r.Outputs) == 0 || len(r.Outputs) > 16 {
		return errors.New("Explicit source, native model and outputs required")
	}
	seen := map[string]bool{}
	for _, p := range r.Outputs {
		if !validOutput(p) || seen[p] {
			return errors.New("Choose distinct relative output files")
		}
		seen[p] = true
	}
	return nil
}

var ErrInProgress = errors.New("Docker operation in progress")

func lock(root string) (func(), error) {
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(root, ".lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, ErrInProgress
	}
	return func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN); _ = f.Close() }, nil
}
func save(root string, r *Run) error {
	b, e := json.Marshal(r)
	if e != nil {
		return e
	}
	return atomicfile.Write(filepath.Join(root, "run.json"), b, 0600)
}
func Read(root string) (Run, error) {
	var r Run
	b, e := os.ReadFile(filepath.Join(root, "run.json"))
	if e == nil {
		e = json.Unmarshal(b, &r)
	}
	return r, e
}

func RequestCancel(root string) error {
	if err := os.MkdirAll(root, 0700); err != nil {
		return err
	}
	return atomicfile.Write(filepath.Join(root, "cancel.requested"), []byte("cancel\n"), 0600)
}
func CancelRequested(root string) bool {
	_, err := os.Stat(filepath.Join(root, "cancel.requested"))
	return err == nil || !os.IsNotExist(err)
}

type container struct {
	ID    string
	State struct {
		Status   string
		Running  bool
		ExitCode int
	}
	Config struct{ Labels map[string]string }
}

func inspect(ctx context.Context, r *Run) (container, error) {
	var rows []container
	raw, err := output(ctx, r.Request.Config.Context, "inspect", "--type", "container", r.Name)
	if err != nil {
		return container{}, err
	}
	if json.Unmarshal(raw, &rows) != nil || len(rows) != 1 {
		return container{}, errors.New("Container identity unavailable")
	}
	row := rows[0]
	if row.Config.Labels["ms.chiso.run"] != r.Digest || row.Config.Labels["ms.chiso.owner"] != r.Request.Owner || r.ContainerID != "" && row.ID != r.ContainerID {
		return container{}, errors.New("Container ownership mismatch")
	}
	return row, nil
}
func labels(r *Run) []string {
	return []string{"--label", "ms.chiso.run=" + r.Digest, "--label", "ms.chiso.owner=" + r.Request.Owner}
}

// Submit persists identity before any Docker effect. The same request returns
// its original run, including uncertain states. It never starts a replacement.
func Submit(ctx context.Context, root string, req Request, apiKey string) (Run, error) {
	var zero Run
	if err := req.Validate(); err != nil {
		return zero, err
	}
	if apiKey == "" {
		return zero, errors.New("Codex API credential unavailable")
	}
	unlock, err := lock(root)
	if err != nil {
		return zero, err
	}
	defer unlock()
	body, _ := json.Marshal(req)
	digest := fmt.Sprintf("%x", sha256.Sum256(body))
	prior, err := Read(root)
	if err == nil {
		if prior.Digest != digest {
			return zero, errors.New("Original Docker request is immutable")
		}
		return prior, nil
	}
	if !os.IsNotExist(err) {
		return zero, err
	}
	if err = req.Config.Check(ctx); err != nil {
		return zero, err
	}
	r := Run{Request: req, Digest: digest, Name: "chiso-work-" + digest[:24], Phase: "preparing", CreatedAt: time.Now().UTC(), RetainedOwner: req.Owner, CleanupAction: "Inspect and clean this original Docker run"}
	if err = save(root, &r); err != nil {
		return r, err
	}
	if CancelRequested(root) {
		r.Phase = "cancelled"
		r.Cleaned = true
		r.RetainedOwner = ""
		r.CleanupAction = ""
		return r, save(root, &r)
	}
	fail := func(e error) (Run, error) {
		r.Phase = "failed"
		if r.PendingResource != "" {
			r.Phase = "uncertain"
		}
		r.Reason = e.Error()
		_ = save(root, &r)
		return r, e
	}
	for _, suffix := range []string{"-work", "-state"} {
		r.PendingResource = "volume:" + r.Name + suffix
		if err = save(root, &r); err != nil {
			return r, err
		}
		args := append([]string{"volume", "create"}, labels(&r)...)
		args = append(args, r.Name+suffix)
		if _, err = output(ctx, req.Config.Context, args...); err != nil {
			return fail(err)
		}
		r.PendingResource = ""
		if err = save(root, &r); err != nil {
			return r, err
		}
	}
	network := "none"
	if req.Config.Network == "egress" {
		network = r.Name + "-net"
		r.PendingResource = "network:" + network
		if err = save(root, &r); err != nil {
			return r, err
		}
		args := append([]string{"network", "create", "--driver", "bridge"}, labels(&r)...)
		args = append(args, network)
		if _, err = output(ctx, req.Config.Context, args...); err != nil {
			return fail(err)
		}
		r.PendingResource = ""
		if err = save(root, &r); err != nil {
			return r, err
		}
	}
	args := []string{"create", "--pull=never", "-i", "--init", "--name", r.Name, "--restart", "no", "--read-only", "--env", fmt.Sprintf("CHISO_JOB_SECONDS=%d", req.Config.Seconds), "--network", network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", fmt.Sprint(req.Config.PIDs), "--memory", fmt.Sprintf("%dm", req.Config.MemoryMB), "--cpus", fmt.Sprint(req.Config.CPUs), "--tmpfs", "/tmp:uid=1001,gid=1001,size=128m", "--tmpfs", "/run/secrets:uid=1001,gid=1001,mode=0700,size=1m", "--mount", "type=volume,src=" + r.Name + "-work,dst=/work", "--mount", "type=volume,src=" + r.Name + "-state,dst=/state"}
	args = append(args, labels(&r)...)
	args = append(args, req.Config.Image)
	r.PendingResource = "container:" + r.Name
	if err = save(root, &r); err != nil {
		return r, err
	}
	if _, err = output(ctx, req.Config.Context, args...); err != nil {
		return fail(err)
	}
	current, err := inspect(ctx, &r)
	if err != nil {
		return fail(err)
	}
	r.ContainerID = current.ID
	r.PendingResource = ""
	if err = save(root, &r); err != nil {
		return r, err
	}
	if err = copySource(ctx, &r); err != nil {
		return fail(err)
	}
	if CancelRequested(root) {
		return fail(errors.New("Work was cancelled"))
	}
	r.StartAttempted = true
	r.Phase = "submitted"
	if err = save(root, &r); err != nil {
		return r, err
	}
	// Start detached. `start -a` proxies client signals into the task and would
	// turn an ordinary coordinator restart into a container cancellation.
	if _, err = output(ctx, req.Config.Context, "start", r.ContainerID); err != nil {
		r.Phase = "uncertain"
		r.Reason = "Inspect the original container start"
		_ = save(root, &r)
		return r, err
	}
	// Docker owns the running task beyond the coordinator process. Loss of this
	// client's acknowledgement is reconciled by Observe, never another start.
	payload, _ := json.Marshal(map[string]any{"operationId": req.OperationID, "goal": req.Goal, "model": req.Model, "effort": req.Effort, "apiKey": apiKey, "deadlineSeconds": req.Config.Seconds})
	go func() {
		launchCtx, cancel := context.WithTimeout(context.Background(), time.Duration(req.Config.Seconds+30)*time.Second)
		defer cancel()
		cmd := command(launchCtx, req.Config.Context, "attach", "--sig-proxy=false", r.ContainerID)
		cmd.Stdin = bytes.NewReader(append(payload, '\n'))
		cmd.Stdout = io.Discard
		cmd.Stderr = io.Discard
		_ = cmd.Run() // Observation uses durable Docker/native state, not this exit.
		for i := range payload {
			payload[i] = 0
		}
	}()
	return r, nil
}
func copySource(ctx context.Context, r *Run) error {
	// git archive includes exactly the immutable revision, no ignored home files,
	// .git credentials, untracked files or live source mount.
	cmd := exec.CommandContext(ctx, "git", "-C", r.Request.Repository, "archive", "--format=tar", r.Request.Revision)
	var archive limitedBuffer
	cmd.Stdout = &archive
	cmd.Stderr = io.Discard
	if err := cmd.Run(); err != nil || archive.overflow {
		return errors.New("Source archive unavailable or too large")
	}
	reader := tar.NewReader(bytes.NewReader(archive.Bytes()))
	var normalized bytes.Buffer
	writer := tar.NewWriter(&normalized)
	for {
		h, err := reader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		// git archive emits a global PAX commit header, not a filesystem entry.
		if h.Typeflag == tar.TypeXGlobalHeader {
			continue
		}
		p := strings.TrimSuffix(h.Name, "/")
		if !validOutput(p) || (h.Typeflag != tar.TypeReg && h.Typeflag != tar.TypeDir) {
			return errors.New("Source requires regular files and directories")
		}
		h.Uid = 1001
		h.Gid = 1001
		h.Uname = ""
		h.Gname = ""
		h.Mode &= 0777
		if err = writer.WriteHeader(h); err != nil {
			return err
		}
		if _, err = io.Copy(writer, reader); err != nil {
			return err
		}
	}
	if err := writer.Close(); err != nil {
		return err
	}
	cp := command(ctx, r.Request.Config.Context, "cp", "-a", "-", r.ContainerID+":/work")
	cp.Stdin = &normalized
	cp.Stdout = io.Discard
	cp.Stderr = io.Discard
	if cp.Run() != nil {
		return errors.New("Source transfer unavailable")
	}
	return nil
}

func Observe(ctx context.Context, root string) (Run, error) {
	unlock, err := lock(root)
	if err != nil {
		return Run{}, err
	}
	defer unlock()
	r, err := Read(root)
	if err != nil {
		return r, err
	}
	if r.Cleaned {
		return r, nil
	}
	id, err := Engine(ctx, r.Request.Config.Context)
	if err != nil {
		return r, err
	}
	if id != r.Request.Config.DaemonID {
		return r, errors.New("Docker engine changed")
	}
	c, err := inspect(ctx, &r)
	if err != nil {
		return r, err
	}
	r.Lifecycle = c.State.Status
	if !c.State.Running {
		code := c.State.ExitCode
		r.ExitCode = &code
	}
	if !r.StartAttempted {
		return r, errors.New("Inspect the original preparation; no task was started")
	}
	raw, copyErr := output(ctx, r.Request.Config.Context, "cp", r.ContainerID+":/state/status.json", "-")
	if copyErr == nil {
		tr := tar.NewReader(bytes.NewReader(raw))
		h, e := tr.Next()
		if e == nil && h.Typeflag == tar.TypeReg && h.Size < 128<<10 {
			var s struct {
				ReportedOutcome string
				Questions       json.RawMessage
				Phase           string
				NativeID        string
				NativeState     string
				Reason          string
				OperationID     string
				Goal            string
			}
			b, _ := io.ReadAll(io.LimitReader(tr, 128<<10))
			if json.Unmarshal(b, &s) == nil && s.OperationID == r.Request.OperationID && s.Goal == r.Request.Goal {
				r.NativeID = s.NativeID
				r.NativeState = s.NativeState
				r.Reason = s.Reason
				r.ReportedOutcome = s.ReportedOutcome
				r.Questions = s.Questions
				r.ReportedPhase = s.Phase
				if c.State.Running {
					r.Phase = "running"
				} else if s.Phase == "complete" && c.State.ExitCode == 0 && s.NativeState == "complete" {
					r.Phase = "finished"
				} else if s.Phase == "blocked" || s.Phase == "unsupported" || s.Phase == "cancelled" {
					r.Phase = s.Phase
				} else {
					r.Phase = "failed"
				}
			}
		}
	}
	if !c.State.Running && r.Phase != "finished" && r.Phase != "blocked" && r.Phase != "unsupported" && r.Phase != "cancelled" {
		r.Phase = "uncertain"
		if c.State.Status == "exited" {
			r.Phase = "failed"
		}
	}
	if c.State.Running && time.Since(r.CreatedAt) > time.Duration(r.Request.Config.Seconds+30)*time.Second {
		_, err = output(ctx, r.Request.Config.Context, "stop", "--time", "2", r.ContainerID)
		if err != nil {
			return r, err
		}
		r.Phase = "failed"
		r.Reason = "Deadline reached"
	}
	if err = save(root, &r); err != nil {
		return r, err
	}
	return r, nil
}

// Receive copies only declared regular output files, into a new private
// destination. Hashes are observed evidence; caller verification stays separate.
func Receive(ctx context.Context, root string) (Run, error) {
	r, err := Observe(ctx, root)
	if err != nil {
		return r, err
	}
	unlock, err := lock(root)
	if err != nil {
		return r, err
	}
	defer unlock()
	r, err = Read(root)
	if err != nil {
		return r, err
	}
	if r.ReceivedPath != "" {
		return r, verifyFiles(r)
	}
	if !slices.Contains([]string{"finished", "blocked", "failed", "cancelled", "unsupported"}, r.Phase) {
		return r, errors.New("Wait for the original worker to stop")
	}
	c, err := inspect(ctx, &r)
	if err != nil {
		return r, err
	}
	if c.State.Status != "exited" || c.State.Running {
		return r, errors.New("Wait for the original worker to stop")
	}
	dest, err := os.MkdirTemp(root, "return-")
	if err != nil {
		return r, err
	}
	files := map[string]string{}
	for _, name := range r.Request.Outputs {
		raw, e := output(ctx, r.Request.Config.Context, "cp", r.ContainerID+":/work/"+name, "-")
		if e != nil {
			return r, e
		}
		tr := tar.NewReader(bytes.NewReader(raw))
		h, e := tr.Next()
		if e != nil || h.Typeflag != tar.TypeReg || h.Size > 8<<20 || h.Size < 0 {
			return r, errors.New("Return requires bounded regular files")
		}
		data, e := io.ReadAll(io.LimitReader(tr, 8<<20+1))
		if e != nil || len(data) > 8<<20 {
			return r, errors.New("Return exceeds limit")
		}
		if _, e = tr.Next(); e != io.EOF {
			return r, errors.New("Return contains unexpected entries")
		}
		path := filepath.Join(dest, name)
		if e = os.MkdirAll(filepath.Dir(path), 0700); e != nil {
			return r, e
		}
		if e = os.WriteFile(path, data, 0600); e != nil {
			return r, e
		}
		files[name] = fmt.Sprintf("%x", sha256.Sum256(data))
	}
	r.ReceivedPath = dest
	r.Files = files
	r.Phase = "received"
	return r, save(root, &r)
}
func verifyFiles(r Run) error {
	if len(r.Files) != len(r.Request.Outputs) {
		return errors.New("Receive every declared output first")
	}
	for name, digest := range r.Files {
		path := filepath.Join(r.ReceivedPath, name)
		info, e := os.Lstat(path)
		if e != nil || !info.Mode().IsRegular() {
			return errors.New("Returned file changed")
		}
		b, e := os.ReadFile(path)
		if e != nil || fmt.Sprintf("%x", sha256.Sum256(b)) != digest {
			return errors.New("Returned file changed")
		}
	}
	return nil
}

// CleanupPreparation fences a request which failed before the run journal was
// admitted. It can prove zero resources only while holding the same admission
// lock and querying all resource classes against the exact planned digest.
func CleanupPreparation(ctx context.Context, root string, req Request, cancel bool) (Run, error) {
	unlock, err := lock(root)
	if err != nil {
		return Run{}, err
	}
	if r, e := Read(root); e == nil {
		unlock()
		return Cleanup(ctx, root, cancel)
	} else if !os.IsNotExist(e) {
		unlock()
		return r, e
	}
	defer unlock()
	if err = req.Validate(); err != nil {
		return Run{}, err
	}
	raw, _ := json.Marshal(req)
	digest := fmt.Sprintf("%x", sha256.Sum256(raw))
	r := Run{Request: req, Digest: digest, Name: "chiso-work-" + digest[:24], Phase: "uncertain", RetainedOwner: req.Owner, CleanupAction: "Inspect the original Docker admission", CreatedAt: time.Now().UTC()}
	id, err := Engine(ctx, req.Config.Context)
	if err != nil {
		return r, err
	}
	if id != req.Config.DaemonID {
		return r, errors.New("Docker engine changed")
	}
	for _, kind := range []string{"container", "network", "volume"} {
		args := []string{kind, "ls", "-q", "--filter", "label=ms.chiso.run=" + digest}
		if kind == "container" {
			args = []string{"ps", "-aq", "--filter", "label=ms.chiso.run=" + digest}
		}
		data, e := output(ctx, req.Config.Context, args...)
		if e != nil || len(bytes.TrimSpace(data)) > 0 {
			return r, errors.New("Original Docker admission requires inspection")
		}
	}
	r.Phase = "failed"
	if cancel || CancelRequested(root) {
		r.Phase = "cancelled"
	}
	r.Cleaned = true
	r.Lifecycle = "absent"
	r.RetainedOwner = ""
	r.CleanupAction = ""
	return r, save(root, &r)
}

// Cleanup only removes exact resources with matching durable ownership. A
// failed cleanup retains a named owner and actionable receipt for later retry.
func Cleanup(ctx context.Context, root string, cancel bool) (Run, error) {
	unlock, err := lock(root)
	if err != nil {
		return Run{}, err
	}
	defer unlock()
	r, err := Read(root)
	if err != nil {
		return r, err
	}
	if r.Cleaned {
		return r, nil
	}
	id, err := Engine(ctx, r.Request.Config.Context)
	if err != nil {
		return r, err
	}
	if id != r.Request.Config.DaemonID {
		return r, errors.New("Docker engine changed")
	}
	if r.PendingResource != "" {
		kind, name, ok := strings.Cut(r.PendingResource, ":")
		if !ok {
			return r, errors.New("Inspect the original resource admission")
		}
		raw, e := output(ctx, r.Request.Config.Context, kind, "inspect", name, "--format", "{{json .Labels}}")
		if kind == "container" {
			raw, e = output(ctx, r.Request.Config.Context, "inspect", name, "--format", "{{json .Config.Labels}}")
		}
		var tags map[string]string
		if e != nil || json.Unmarshal(raw, &tags) != nil || tags["ms.chiso.run"] != r.Digest || tags["ms.chiso.owner"] != r.Request.Owner {
			return r, errors.New("Original resource admission is uncertain")
		}
		r.PendingResource = ""
		if err = save(root, &r); err != nil {
			return r, err
		}
	}
	c, inspectErr := inspect(ctx, &r)
	if inspectErr == nil {
		if c.State.Running && !cancel {
			return r, errors.New("Cancel the running task first")
		}
		if _, err = output(ctx, r.Request.Config.Context, "rm", "-f", c.ID); err != nil {
			return r, err
		}
	} else {
		raw, e := output(ctx, r.Request.Config.Context, "ps", "-aq", "--filter", "name=^/"+r.Name+"$")
		if e != nil || len(bytes.TrimSpace(raw)) != 0 {
			return r, inspectErr
		}
	}
	for _, entry := range []struct{ kind, name string }{{"network", r.Name + "-net"}, {"volume", r.Name + "-work"}, {"volume", r.Name + "-state"}} {
		raw, e := output(ctx, r.Request.Config.Context, entry.kind, "ls", "--filter", "name="+entry.name, "--format", "{{.Name}}")
		if e != nil {
			return r, e
		}
		found := false
		for _, name := range strings.Fields(string(raw)) {
			if name == entry.name {
				found = true
			}
		}
		if !found {
			continue
		}
		raw, e = output(ctx, r.Request.Config.Context, entry.kind, "inspect", entry.name, "--format", "{{json .Labels}}")
		var tags map[string]string
		if e != nil || json.Unmarshal(raw, &tags) != nil || tags["ms.chiso.run"] != r.Digest || tags["ms.chiso.owner"] != r.Request.Owner {
			return r, errors.New("Resource ownership mismatch")
		}
		if _, e = output(ctx, r.Request.Config.Context, entry.kind, "rm", entry.name); e != nil {
			return r, e
		}
	}
	// Removal acknowledgements alone are insufficient: independently list each
	// resource class by immutable ownership digest before recording clean.
	for _, kind := range []string{"container", "network", "volume"} {
		args := []string{kind, "ls", "-q", "--filter", "label=ms.chiso.run=" + r.Digest}
		if kind == "container" {
			args = []string{"ps", "-aq", "--filter", "label=ms.chiso.run=" + r.Digest}
		}
		raw, e := output(ctx, r.Request.Config.Context, args...)
		if e != nil || len(bytes.TrimSpace(raw)) != 0 {
			return r, errors.New("Resource cleanup incomplete")
		}
	}
	r.Cleaned = true
	r.Lifecycle = "removed"
	r.RetainedOwner = ""
	r.CleanupAction = ""
	if cancel && r.ReceivedPath == "" {
		r.Phase = "cancelled"
	}
	return r, save(root, &r)
}

// Verify records acceptance only after app receipt, independent caller evidence
// and verified teardown. A successful native goal or CLI cannot bypass it.
func Verify(root, account string) (Run, error) {
	unlock, err := lock(root)
	if err != nil {
		return Run{}, err
	}
	defer unlock()
	r, err := Read(root)
	if err != nil {
		return r, err
	}
	if r.ReceivedPath == "" || !r.Cleaned || strings.TrimSpace(account) == "" {
		return r, errors.New("Receive, inspect and clean the return first")
	}
	if err = verifyFiles(r); err != nil {
		return r, err
	}
	r.Phase = "verified"
	return r, save(root, &r)
}
