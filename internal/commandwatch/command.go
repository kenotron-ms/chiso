// Package commandwatch observes explicit commands and evaluates versioned,
// deterministic rules. It has no dependency on chats, agents or delivery.
package commandwatch

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const Version = 1

type Command struct {
	Executable     string   `json:"executable"`
	Args           []string `json:"args"`
	TimeoutSeconds int      `json:"timeoutSeconds"`
	MaxOutputBytes int      `json:"maxOutputBytes"`
	OutputContract string   `json:"outputContract,omitempty"`
	// Credentials are inherited from the server's existing CLI context. Never
	// accept an environment map or persist stdout/stderr in the Jobs history.
}

// Artifact is setup-authored code. Its immutable source and digest are part of
// the reviewed definition, never obtained from an observer's output.
type Artifact struct {
	Name    string `json:"name"`
	Version int    `json:"version"`
	Source  string `json:"source"`
	SHA256  string `json:"sha256"`
}
type Projection struct {
	Format       string   `json:"format"`          // json or text
	Paths        []string `json:"paths,omitempty"` // RFC 6901 pointers; empty selects root
	SortArrays   bool     `json:"sortArrays,omitempty"`
	IdentityPath string   `json:"identityPath,omitempty"`
}
type Predicate struct {
	Op     string            `json:"op"` // equals, in, exists, contains
	Path   string            `json:"path,omitempty"`
	Value  json.RawMessage   `json:"value,omitempty"`
	Values []json.RawMessage `json:"values,omitempty"`
}
type Definition struct {
	Version            int        `json:"version"`
	Observer           Command    `json:"observer"`
	Projection         Projection `json:"projection"`
	Mode               string     `json:"mode"` // change or match
	Predicate          *Predicate `json:"predicate,omitempty"`
	Continuous         bool       `json:"continuous"`
	IgnoreInitialMatch bool       `json:"ignoreInitialMatch,omitempty"`
	IntervalSeconds    int        `json:"intervalSeconds"`
	Artifact           *Artifact  `json:"artifact,omitempty"`
	// Empty preserves informational watch alerts. Signal emission is opt-in.
	Delivery string `json:"delivery,omitempty"` // alert, signals, signals-and-alert
}
type Sample struct {
	Digest     string          `json:"digest"`
	Identity   string          `json:"identity,omitempty"`
	Matched    bool            `json:"matched"`
	At         time.Time       `json:"at"`
	Checkpoint json.RawMessage `json:"checkpoint,omitempty"`
	// Candidates are transient; the host must journal its own validated envelope
	// together with the checkpoint before dropping this successful observation.
	Signals []SignalCandidate `json:"-"`
}
type State struct {
	Baseline *Sample `json:"baseline,omitempty"`
	Sequence int     `json:"sequence"`
	// Retain output digests and optional explicit detector checkpoints, never
	// raw stdout/stderr. Detector authors must keep credentials out of state.
	LastError string `json:"lastError,omitempty"`
}

func (d *Definition) Validate() error {
	if runtime.GOOS == "windows" {
		return errors.New("command watches require Unix process-group cleanup; Windows observers are not supported")
	}
	if d.Version != Version {
		return errors.New("unsupported command watch version")
	}
	c := &d.Observer
	if c.OutputContract != "" && c.OutputContract != "detector.v1" {
		return errors.New("unsupported observer outputContract")
	}
	if c.OutputContract == "detector.v1" && d.Projection.Format != "json" {
		return errors.New("detector.v1 requires JSON output")
	}
	if d.Delivery != "" && d.Delivery != "alert" && d.Delivery != "signals" && d.Delivery != "signals-and-alert" {
		return errors.New("delivery must be alert, signals or signals-and-alert")
	}
	if d.EmitsSignals() && (c.OutputContract != "detector.v1" || d.Artifact == nil) {
		return errors.New("signal delivery requires an owned artifact and detector.v1")
	}
	if d.EmitsSignals() && d.Artifact.Version > 2147483647 {
		return errors.New("signal detector version must fit a CloudEvents 32-bit integer")
	}
	slots := 0
	for _, arg := range c.Args {
		if arg == "{{artifact}}" {
			slots++
		}
	}
	if a := d.Artifact; a != nil {
		if a.Version < 1 || a.Name == "" || a.Name == "." || a.Name == ".." || len(a.Name) > 80 || len(a.Source) == 0 || len(a.Source) > 16384 {
			return errors.New("artifact requires a name, positive version and 1–16384 source bytes")
		}
		for _, r := range a.Name {
			if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-') {
				return errors.New("invalid artifact name")
			}
		}
		digest := fmt.Sprintf("%x", sha256.Sum256([]byte(a.Source)))
		if a.SHA256 != "" && a.SHA256 != digest {
			return errors.New("artifact sha256 does not match source")
		}
		a.SHA256 = digest
		if slots != 1 {
			return errors.New("owned artifact requires exactly one literal {{artifact}} argument")
		}
	} else if slots != 0 {
		return errors.New("{{artifact}} requires owned artifact source")
	}
	if strings.TrimSpace(c.Executable) == "" || len(c.Executable) > 4096 || strings.ContainsRune(c.Executable, 0) {
		return errors.New("explicit executable is required")
	}
	if len(c.Args) > 128 {
		return errors.New("at most 128 arguments")
	}
	size := 0
	for _, a := range c.Args {
		size += len(a)
		if strings.ContainsRune(a, 0) {
			return errors.New("invalid argument")
		}
	}
	if size > 16384 {
		return errors.New("arguments exceed 16 KiB")
	}
	// Shell evaluation is deliberately outside this contract. Use an existing
	// reviewed observer executable/script with its own explicit argument vector.
	base := strings.ToLower(filepath.Base(c.Executable))
	switch strings.TrimSuffix(base, ".exe") {
	case "sh", "bash", "zsh", "fish", "dash", "cmd", "powershell", "pwsh":
		return errors.New("shell observers are unsupported; supply an executable and argument vector")
	}
	if c.TimeoutSeconds == 0 {
		c.TimeoutSeconds = 15
	}
	if c.TimeoutSeconds < 1 || c.TimeoutSeconds > 40 {
		return errors.New("timeoutSeconds must be 1–40")
	}
	if c.MaxOutputBytes == 0 {
		c.MaxOutputBytes = 65536
	}
	if c.MaxOutputBytes < 64 || c.MaxOutputBytes > 262144 {
		return errors.New("maxOutputBytes must be 64–262144")
	}
	if d.IntervalSeconds == 0 {
		d.IntervalSeconds = 30
	}
	if d.IntervalSeconds < 30 || d.IntervalSeconds > 3600 {
		return errors.New("intervalSeconds must be 30–3600")
	}
	if d.Mode != "change" && d.Mode != "match" {
		return errors.New("mode must be change or match")
	}
	if d.Projection.Format != "json" && d.Projection.Format != "text" {
		return errors.New("projection format must be json or text")
	}
	if len(d.Projection.Paths) > 32 {
		return errors.New("at most 32 projection paths")
	}
	for _, p := range append(append([]string{}, d.Projection.Paths...), d.Projection.IdentityPath) {
		if !validPointer(p) {
			return errors.New("paths must be RFC 6901 JSON pointers")
		}
	}
	if d.Mode == "match" {
		p := d.Predicate
		if p == nil || !validPointer(p.Path) {
			return errors.New("match requires a predicate with a JSON pointer path")
		}
		switch p.Op {
		case "exists":
		case "equals", "contains":
			if !json.Valid(p.Value) {
				return errors.New("predicate value must be JSON")
			}
			if p.Op == "contains" {
				var s string
				if json.Unmarshal(p.Value, &s) != nil || s == "" || len(s) > 4096 {
					return errors.New("contains requires a nonempty literal string of at most 4096 bytes")
				}
			}
		case "in":
			if len(p.Values) == 0 || len(p.Values) > 32 {
				return errors.New("in requires 1–32 JSON values")
			}
			for _, v := range p.Values {
				if !json.Valid(v) {
					return errors.New("invalid predicate value")
				}
			}
		default:
			return errors.New("unsupported predicate")
		}
	}
	return nil
}
func validPointer(p string) bool {
	if len(p) > 1024 || (p != "" && p[0] != '/') {
		return false
	}
	for i := 0; i < len(p); i++ {
		if p[i] == '~' {
			i++
			if i == len(p) || (p[i] != '0' && p[i] != '1') {
				return false
			}
		}
	}
	return true
}
func pointer(v any, p string) (any, bool) {
	if p == "" {
		return v, true
	}
	for _, s := range strings.Split(p[1:], "/") {
		s = strings.ReplaceAll(strings.ReplaceAll(s, "~1", "/"), "~0", "~")
		switch x := v.(type) {
		case map[string]any:
			var ok bool
			v, ok = x[s]
			if !ok {
				return nil, false
			}
		case []any:
			if s == "" || len(s) > 1 && s[0] == '0' {
				return nil, false
			}
			for _, digit := range s {
				if digit < '0' || digit > '9' {
					return nil, false
				}
			}
			i, e := strconv.Atoi(s)
			if e != nil || i < 0 || i >= len(x) {
				return nil, false
			}
			v = x[i]
		default:
			return nil, false
		}
	}
	return v, true
}
func canonical(v any, sortArrays bool) []byte {
	v = normalize(v, sortArrays)
	b, _ := json.Marshal(v)
	return b
}

// Keep exact decimal values without float rounding or expanding large exponents.
// For example 1, 1.0 and 100e-2 all become 1e0; negative zero becomes zero.
func canonicalNumber(number json.Number) json.Number {
	text := string(number)
	sign := ""
	if strings.HasPrefix(text, "-") {
		sign, text = "-", text[1:]
	}
	exponentText := "0"
	if index := strings.IndexAny(text, "eE"); index >= 0 {
		exponentText, text = text[index+1:], text[:index]
	}
	fraction := 0
	if index := strings.IndexByte(text, '.'); index >= 0 {
		fraction = len(text) - index - 1
		text = text[:index] + text[index+1:]
	}
	text = strings.TrimLeft(text, "0")
	if text == "" {
		return json.Number("0")
	}
	digits := strings.TrimRight(text, "0")
	var exponent big.Int
	if _, valid := exponent.SetString(exponentText, 10); !valid {
		return number // Inputs come from the validating JSON decoder.
	}
	exponent.Add(&exponent, big.NewInt(int64(len(text)-len(digits)-fraction)))
	return json.Number(sign + digits + "e" + exponent.String())
}
func normalize(v any, sortArrays bool) any {
	switch x := v.(type) {
	case json.Number:
		return canonicalNumber(x)
	case []any:
		a := make([]any, len(x))
		for i, e := range x {
			a[i] = normalize(e, sortArrays)
		}
		if sortArrays {
			sort.SliceStable(a, func(i, j int) bool {
				left, _ := json.Marshal(a[i])
				right, _ := json.Marshal(a[j])
				return bytes.Compare(left, right) < 0
			})
		}
		return a
	case map[string]any:
		a := map[string]any{}
		for k, e := range x {
			a[k] = normalize(e, sortArrays)
		}
		return a
	}
	return v
}
func equal(v any, raw json.RawMessage) bool {
	var other any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if dec.Decode(&other) != nil {
		return false
	}
	return bytes.Equal(canonical(v, false), canonical(other, false))
}

// boundedOutput drains neither unlimited output nor secrets into retained history.
// Returning an error closes the pipe; CommandContext then cancels the whole group.
type boundedOutput struct {
	mu       sync.Mutex
	data     []byte
	limit    int
	overflow bool
	cancel   context.CancelFunc
}

func (b *boundedOutput) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(p) > b.limit-len(b.data) {
		b.overflow = true
		b.cancel()
		return 0, errors.New("output limit")
	}
	b.data = append(b.data, p...)
	return len(p), nil
}
func Observe(parent context.Context, d Definition, cwd string, checkpoint json.RawMessage) (Sample, error) {
	ctx, cancel := context.WithTimeout(parent, time.Duration(d.Observer.TimeoutSeconds)*time.Second)
	defer cancel()
	output := &boundedOutput{limit: d.Observer.MaxOutputBytes, cancel: cancel}
	// Stderr shares the byte budget but is discarded after execution, and is
	// never included in errors: CLI errors can echo credentials or private data.
	stderr := &boundedOutput{limit: d.Observer.MaxOutputBytes, cancel: cancel}
	cmd := exec.CommandContext(ctx, d.Observer.Executable, d.Observer.Args...)
	cmd.Dir = cwd
	cmd.Stdout = output
	cmd.Stderr = stderr
	cmd.Stdin = nil
	if d.Observer.OutputContract == "detector.v1" {
		if len(checkpoint) == 0 {
			checkpoint = json.RawMessage("null")
		}
		input, _ := json.Marshal(struct {
			Version    int             `json:"version"`
			Checkpoint json.RawMessage `json:"checkpoint"`
		}{1, checkpoint})
		cmd.Stdin = bytes.NewReader(input)
	}
	configureProcess(cmd)
	cmd.WaitDelay = time.Second
	err := cmd.Start()
	if err == nil {
		defer cleanupProcess(cmd)
		err = cmd.Wait()
	}
	if output.overflow || stderr.overflow {
		return Sample{}, errors.New("command output limit exceeded")
	}
	if ctx.Err() != nil {
		return Sample{}, errors.New("command timed out or was cancelled")
	}
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return Sample{}, fmt.Errorf("command exited with status %d (inspect CLI credentials/access locally)", exit.ExitCode())
		}
		return Sample{}, errors.New("command could not start; check executable and project directory")
	}
	if !utf8.Valid(output.data) {
		return Sample{}, errors.New("command returned invalid UTF-8")
	}
	var value any
	if d.Projection.Format == "json" {
		dec := json.NewDecoder(bytes.NewReader(output.data))
		dec.UseNumber()
		if dec.Decode(&value) != nil {
			return Sample{}, errors.New("command returned malformed JSON")
		}
		var extra any
		if dec.Decode(&extra) != io.EOF {
			return Sample{}, errors.New("command returned trailing or malformed JSON")
		}
		if value == nil {
			return Sample{}, errors.New("command returned no observation (null)")
		}
	} else {
		value = string(output.data)
	}
	s := Sample{At: time.Now().UTC()}
	if d.Observer.OutputContract == "detector.v1" {
		envelope, ok := value.(map[string]any)
		if !ok || envelope["version"] != json.Number("1") {
			return Sample{}, errors.New("invalid detector.v1 envelope/version")
		}
		observation, present := envelope["observation"]
		if !present || observation == nil {
			return Sample{}, errors.New("detector observation is missing")
		}
		state, _ := json.Marshal(envelope["checkpoint"])
		if len(state) > 4096 {
			return Sample{}, errors.New("detector checkpoint exceeds 4096 bytes")
		}
		s.Checkpoint = state
		value = observation
		if d.EmitsSignals() {
			object, ok := observation.(map[string]any)
			if !ok {
				return Sample{}, errors.New("signal observation must be an object")
			}
			s.Signals, err = decodeSignalCandidates(object["signals"])
			if err != nil {
				return Sample{}, err
			}
		}
	}
	if p := d.Projection.IdentityPath; p != "" {
		id, ok := pointer(value, p)
		if !ok || id == nil || bytes.Equal(canonical(id, false), []byte(`""`)) {
			return Sample{}, errors.New("observation identity is missing")
		}
		s.Identity = fmt.Sprintf("%x", sha256.Sum256(canonical(id, false)))
	}
	selected := value
	if len(d.Projection.Paths) > 0 {
		m := map[string]any{}
		for _, p := range d.Projection.Paths {
			v, ok := pointer(value, p)
			if !ok {
				return Sample{}, errors.New("required projection field is missing")
			}
			m[p] = v
		}
		selected = m
	}
	s.Digest = fmt.Sprintf("%x", sha256.Sum256(canonical(selected, d.Projection.SortArrays)))
	if d.Mode == "match" {
		p := d.Predicate
		v, ok := pointer(value, p.Path)
		if !ok && p.Op != "exists" {
			return Sample{}, errors.New("predicate field is missing")
		}
		switch p.Op {
		case "exists":
			s.Matched = ok && v != nil
		case "equals":
			s.Matched = ok && equal(v, p.Value)
		case "in":
			for _, r := range p.Values {
				if ok && equal(v, r) {
					s.Matched = true
					break
				}
			}
		case "contains":
			var literal string
			_ = json.Unmarshal(p.Value, &literal)
			text, isText := v.(string)
			s.Matched = ok && isText && strings.Contains(text, literal)
		}
	}
	return s, nil
}

// Advance changes only on successful observations. Errors must never call it.
// Match alerts are edges: false→true or a new identity already matching.
func Advance(d Definition, state *State, s Sample) bool {
	previous := state.Baseline
	trigger := false
	if d.Mode == "change" {
		trigger = previous != nil && previous.Digest != s.Digest
	} else {
		trigger = s.Matched && ((previous == nil && !d.IgnoreInitialMatch) || (previous != nil && (!previous.Matched || previous.Identity != s.Identity)))
	}
	state.Baseline = &s
	state.LastError = ""
	if trigger {
		state.Sequence++
	}
	return trigger
}
