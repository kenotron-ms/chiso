// Package factory runs durable software delivery through Chiso's native chats.
// Plans and worker turns may finish independently of the requested outcome.
package factory

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

type Spec struct {
	Workspace    string   `json:"workspace"`
	Brief        string   `json:"brief"`
	Requirements []string `json:"requirements"`
	Harness      string   `json:"harness"`
	MaxAttempts  int      `json:"maxAttempts"`
}
type Attempt struct {
	ID                string          `json:"id"`
	Kind              string          `json:"kind"`
	Task              string          `json:"task"`
	ChatID            string          `json:"chatId"`
	State             string          `json:"state"`
	ResultPath        string          `json:"resultPath"`
	Commit            string          `json:"commit"`
	SourceStatus      string          `json:"sourceStatus"`
	RecoveryRequested bool            `json:"recoveryRequested,omitempty"`
	StartedAt         time.Time       `json:"startedAt"`
	FinishedAt        *time.Time      `json:"finishedAt,omitempty"`
	Result            json.RawMessage `json:"result,omitempty"`
}
type Run struct {
	Version       int       `json:"version"`
	ID            string    `json:"id"`
	Spec          Spec      `json:"spec"`
	Server        string    `json:"server"`
	State         string    `json:"state"`
	Detail        string    `json:"detail,omitempty"`
	ReplanPending bool      `json:"replanPending,omitempty"`
	Attempts      []Attempt `json:"attempts"`
	CreatedAt     time.Time `json:"createdAt"`
}
type Decision struct {
	Action string `json:"action"`
	Task   string `json:"task"`
	Reason string `json:"reason"`
}
type Finding struct {
	Requirement int      `json:"requirement"`
	Passed      bool     `json:"passed"`
	Evidence    []string `json:"evidence"`
}
type Result struct {
	Summary       string         `json:"summary"`
	Evidence      []string       `json:"evidence"`
	Commit        string         `json:"commit"`
	Findings      []Finding      `json:"findings,omitempty"`
	Investigation *Investigation `json:"investigation,omitempty"`
}

// Investigation records the reuse decision before a run starts making changes.
// These are agent observations; the independent verifier must check their merit.
type Investigation struct {
	ProjectEvidence []string         `json:"projectEvidence"`
	Searches        []SolutionSearch `json:"searches"`
	Options         []SolutionOption `json:"options"`
	NoOptionsReason string           `json:"noOptionsReason,omitempty"`
	Recommendation  string           `json:"recommendation"`
	Reason          string           `json:"reason"`
}
type SolutionSearch struct {
	Query    string   `json:"query"`
	Evidence []string `json:"evidence"`
	Summary  string   `json:"summary"`
}
type SolutionOption struct {
	Name        string `json:"name"`
	Source      string `json:"source"`
	Fit         string `json:"fit"`
	Constraints string `json:"constraints"`
}

func (i Investigation) validate() error {
	if !nonemptyEvidence(i.ProjectEvidence) || len(i.Searches) == 0 || !slices.Contains([]string{"reuse", "adapt", "build"}, i.Recommendation) || strings.TrimSpace(i.Reason) == "" {
		return errors.New("investigation requires project evidence, existing-solution searches and a reuse/adapt/build recommendation")
	}
	for _, s := range i.Searches {
		if strings.TrimSpace(s.Query) == "" || strings.TrimSpace(s.Summary) == "" || !nonemptyEvidence(s.Evidence) {
			return errors.New("each solution search requires its query, findings and inspected sources")
		}
	}
	if len(i.Options) == 0 && (strings.TrimSpace(i.NoOptionsReason) == "" || i.Recommendation != "build") {
		return errors.New("investigation must compare existing options or explain why none were found")
	}
	for _, o := range i.Options {
		if strings.TrimSpace(o.Name) == "" || strings.TrimSpace(o.Source) == "" || strings.TrimSpace(o.Fit) == "" || strings.TrimSpace(o.Constraints) == "" {
			return errors.New("each existing option requires a name, source, fit and constraints")
		}
	}
	return nil
}

func nonemptyEvidence(evidence []string) bool {
	return len(evidence) > 0 && !slices.ContainsFunc(evidence, func(s string) bool { return strings.TrimSpace(s) == "" })
}

func hasInvestigation(r Run) bool {
	for _, a := range r.Attempts {
		var result Result
		if a.Kind == "investigate" && a.State == "completed" && json.Unmarshal(a.Result, &result) == nil && result.Investigation != nil && result.Investigation.validate() == nil {
			return true
		}
	}
	return false
}

type Chat struct {
	ID              string `json:"id"`
	ProjectPath     string `json:"projectPath"`
	State           string `json:"state"`
	LastTurnOutcome string `json:"lastTurnOutcome"`
	LastOutput      string `json:"lastOutput"`
	Archived        bool   `json:"archived"`
}
type Client struct {
	Base, Token string
	HTTP        *http.Client
}

func (c Client) request(ctx context.Context, method, path string, body, result any) error {
	var input io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		input = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.Base+path, input)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
		req.Header.Set("X-Chiso-Remote-Chat", "1")
	}
	client := c.HTTP
	if client == nil {
		timeout := 4 * time.Minute
		if method == http.MethodGet {
			timeout = 15 * time.Second
		}
		client = &http.Client{Timeout: timeout}
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &HTTPError{resp.StatusCode, strings.TrimSpace(string(data))}
	}
	if result != nil {
		return json.Unmarshal(data, result)
	}
	return nil
}

type HTTPError struct {
	Status int
	Detail string
}

func (e *HTTPError) Error() string { return fmt.Sprintf("Chiso HTTP %d: %s", e.Status, e.Detail) }
func ValidateServer(base string) error {
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "http" || (u.Hostname() != "localhost" && u.Hostname() != "127.0.0.1" && u.Hostname() != "::1") || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return errors.New("factory requires the local Chiso HTTP endpoint")
	}
	return nil
}
func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func save(path string, v any) error {
	b, e := json.MarshalIndent(v, "", "  ")
	if e != nil {
		return e
	}
	return atomicfile.Write(path, append(b, '\n'), 0600)
}
func load(path string, v any) error {
	b, e := os.ReadFile(path)
	if e != nil {
		return e
	}
	return json.Unmarshal(b, v)
}
func git(workspace string, args ...string) (string, error) {
	b, e := exec.Command("git", append([]string{"-C", workspace}, args...)...).CombinedOutput()
	if e != nil {
		return "", fmt.Errorf("git %s: %s", strings.Join(args, " "), b)
	}
	return strings.TrimSpace(string(b)), nil
}
func Init(dir string, s Spec, server string) error {
	if err := ValidateServer(server); err != nil {
		return err
	}
	if !filepath.IsAbs(dir) || !filepath.IsAbs(s.Workspace) || strings.TrimSpace(s.Brief) == "" || len(s.Requirements) == 0 {
		return errors.New("absolute state/workspace paths, a brief and requirements are required")
	}
	for _, r := range s.Requirements {
		if strings.TrimSpace(r) == "" {
			return errors.New("empty factory requirement")
		}
	}
	workspace, err := filepath.EvalSymlinks(s.Workspace)
	if err != nil {
		return err
	}
	s.Workspace = workspace
	top, err := git(s.Workspace, "rev-parse", "--show-toplevel")
	if err != nil || filepath.Clean(top) != s.Workspace {
		return errors.New("workspace must be a repository root")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	dir = abs
	if dir == s.Workspace || strings.HasPrefix(dir, s.Workspace+string(os.PathSeparator)) {
		return errors.New("factory state must be outside the source repository")
	}
	if s.Harness == "" {
		s.Harness = "codex"
	}
	if s.MaxAttempts == 0 {
		s.MaxAttempts = 16
	}
	if s.MaxAttempts < 2 || s.MaxAttempts > 100 {
		return errors.New("maxAttempts must be between 2 and 100")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	unlock, err := lockRun(filepath.Join(dir, "runner.lock"))
	if err != nil {
		return fmt.Errorf("factory already running: %w", err)
	}
	defer unlock()
	if _, err := os.Stat(filepath.Join(dir, "run.json")); err == nil {
		return errors.New("factory run already exists")
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return save(filepath.Join(dir, "run.json"), Run{Version: 1, ID: newID(), Spec: s, Server: server, State: "running", CreatedAt: time.Now().UTC(), Attempts: []Attempt{}})
}
func Read(dir string) (Run, error) {
	var r Run
	e := load(filepath.Join(dir, "run.json"), &r)
	if e == nil && r.Version != 1 {
		e = errors.New("unsupported factory run version")
	}
	return r, e
}

// Drive reconciles a reserved chat before considering any new attempt. The
// creation ID is saved before the HTTP call. Missing receipts never cause replay.
func Drive(ctx context.Context, dir string, c Client, resume bool, out io.Writer) error {
	unlock, err := lockRun(filepath.Join(dir, "runner.lock"))
	if err != nil {
		return fmt.Errorf("factory already running: %w", err)
	}
	defer unlock()
	r, err := Read(dir)
	if err != nil {
		return err
	}
	if r.Server != c.Base {
		return errors.New("factory server changed; use its original Chiso endpoint")
	}
	if err := ValidateServer(c.Base); err != nil {
		return err
	}
	path := filepath.Join(dir, "run.json")
	persist := func() error { return save(path, r) }
	defer func() {
		if ctx.Err() != nil && r.State == "running" {
			r.State = "paused"
			r.Detail = "Factory controller interrupted; existing chat retained"
			if err := persist(); err != nil {
				fmt.Fprintln(out, err)
			}
		}
	}()
	if resume {
		if r.State != "paused" && r.State != "blocked" {
			return fmt.Errorf("cannot resume factory in %s", r.State)
		}
		if len(r.Attempts) > 0 {
			a := &r.Attempts[len(r.Attempts)-1]
			if a.State == "cancelled" {
				return errors.New("native worker was stopped; inspect its chat before a new attempt")
			}
			r.ReplanPending = a.Kind == "plan"
		}
		r.State = "running"
		r.Detail = ""
		if err := persist(); err != nil {
			return err
		}
	}
	for r.State == "running" {
		if ctx.Err() != nil {
			r.State = "paused"
			r.Detail = "Factory controller interrupted; existing chat retained"
			if err := persist(); err != nil {
				return err
			}
			return ctx.Err()
		}
		if len(r.Attempts) == 0 || r.Attempts[len(r.Attempts)-1].State == "completed" {
			kind, task := "plan", "Choose the next useful bounded action."
			if len(r.Attempts) > 0 {
				previous := r.Attempts[len(r.Attempts)-1]
				if previous.Kind == "plan" {
					var d Decision
					if err := json.Unmarshal(previous.Result, &d); err != nil {
						return err
					}
					if d.Action == "wait" {
						if !r.ReplanPending {
							r.State = "blocked"
							r.Detail = d.Reason
							return persist()
						}
						task = "Reassess the recorded wait against current evidence and choose the next action."
					} else {
						kind, task = d.Action, d.Task
					}
				} else if previous.Kind == "verify" {
					if passed(r, previous) {
						r.State = "done"
						r.Detail = "Current candidate independently verified against every requirement"
						return persist()
					}
				}
			}
			// Reconcile any in-flight attempt first, including runs created by an
			// older binary. Before any further dispatch, record a reuse decision.
			if !hasInvestigation(r) {
				kind = "investigate"
				task = "Investigate existing solutions for the accepted outcome before selecting an implementation. Inspect reusable project capabilities and search existing products, services, libraries and tools. Compare the best relevant options with custom work and recommend reuse, adapt or build with sources, integration gaps and constraints. Keep the investigation proportionate to the request. Do not change candidate source."
			}
			if len(r.Attempts) >= r.Spec.MaxAttempts {
				r.State = "blocked"
				r.Detail = "Attempt budget reached"
				return persist()
			}
			commit, err := git(r.Spec.Workspace, "rev-parse", "HEAD")
			if err != nil {
				return err
			}
			id := newID()
			status, err := git(r.Spec.Workspace, "status", "--porcelain")
			if err != nil {
				return err
			}
			a := Attempt{ID: id, Kind: kind, Task: task, ChatID: id, State: "reserved", Commit: commit, SourceStatus: status, StartedAt: time.Now().UTC(), ResultPath: filepath.Join(dir, id+".json")}
			r.Attempts = append(r.Attempts, a)
			r.ReplanPending = false
			if err := persist(); err != nil {
				return err
			}
			prompt := makePrompt(r, a)
			if err := os.WriteFile(filepath.Join(dir, id+".prompt.md"), []byte(prompt), 0600); err != nil {
				return err
			}
			fmt.Fprintf(out, "%s %s %s\n", a.Kind, a.ID, a.Task)
			var chat Chat
			// A crash or lost acknowledgement leaves reserved state for observation.
			err = c.request(ctx, http.MethodPost, "/api/sdk-chats", map[string]any{"creationId": a.ChatID, "projectPath": r.Spec.Workspace, "harness": r.Spec.Harness, "prompt": prompt, "memoryExcluded": true}, &chat)
			if err != nil {
				r.Detail = "Chat creation requires reconciliation: " + err.Error()
				if err := persist(); err != nil {
					return err
				}
				// Observe the original reservation below without resending creation.
			} else {
				if chat.ID != a.ChatID || chat.ProjectPath != r.Spec.Workspace {
					return errors.New("Chiso returned a different chat identity or workspace")
				}
				r.Attempts[len(r.Attempts)-1].State = "running"
				if err := persist(); err != nil {
					return err
				}
			}
		}
		a := &r.Attempts[len(r.Attempts)-1]
		var chat Chat
		err := c.request(ctx, http.MethodGet, "/api/sdk-chats/"+url.PathEscape(a.ChatID), nil, &chat)
		if err != nil {
			var h *HTTPError
			if errors.As(err, &h) && h.Status < 500 {
				r.State = "blocked"
				r.Detail = "Inspect original chat admission and access before continuing: " + err.Error()
				if err := persist(); err != nil {
					return err
				}
				return nil
			}
			if ctx.Err() != nil {
				continue
			}
			fmt.Fprintln(out, "Waiting to observe existing chat:", err)
			timer := time.NewTimer(5 * time.Second)
			select {
			case <-ctx.Done():
				timer.Stop()
			case <-timer.C:
			}
			continue
		}
		if chat.ID != a.ChatID || chat.ProjectPath != r.Spec.Workspace {
			return errors.New("reserved chat identity changed")
		}
		if chat.Archived || chat.LastTurnOutcome == "cancelled" {
			a.State = "cancelled"
			r.State = "paused"
			r.Detail = "Worker stopped or archived; human hold retained"
			return persist()
		}
		if chat.State == "failed" || chat.State == "uncertain" {
			if !a.RecoveryRequested {
				var goal struct {
					HumanPaused bool `json:"humanPaused"`
				}
				if err := c.request(ctx, http.MethodGet, "/api/sdk-chats/"+a.ChatID+"/goal", nil, &goal); err != nil {
					return err
				}
				if goal.HumanPaused {
					r.State = "paused"
					r.Detail = "Human goal pause retained"
					return persist()
				}
				a.RecoveryRequested = true
				if err := persist(); err != nil {
					return err
				}
				message := "The factory runtime was interrupted. Reconcile the prior native turn and current workspace before continuing this same attempt. Do not repeat uncertain inputs or external effects. Inspect existing artifacts and processes. Complete the original bounded task if independently possible, or write its partial result with the exact remaining gap. Original task and result path are retained in " + filepath.Join(dir, a.ID+".prompt.md")
				if err := c.request(ctx, http.MethodPost, "/api/sdk-chats/"+a.ChatID+"/control-send", map[string]string{"clientRef": a.ID + ":factory-recovery", "content": message}, nil); err != nil {
					r.Detail = "Recovery admission requires inspection: " + err.Error()
					if e := persist(); e != nil {
						return e
					}
					return err
				}
				continue
			}
			r.State = "blocked"
			r.Detail = "Inspect the existing worker and native receipts before continuing"
			return persist()
		}
		if chat.State == "ready" && chat.LastTurnOutcome == "completed" {
			if err := finish(&r, a); err != nil {
				r.State = "blocked"
				r.Detail = err.Error()
				if e := persist(); e != nil {
					return e
				}
				return nil
			}
			if err := persist(); err != nil {
				return err
			}
			fmt.Fprintf(out, "completed %s %s\n", a.Kind, a.ID)
			continue
		}
		timer := time.NewTimer(3 * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
	}
	fmt.Fprintf(out, "%s %s\n", r.State, r.Detail)
	return nil
}
func finish(r *Run, a *Attempt) error {
	data, err := os.ReadFile(a.ResultPath)
	if err != nil {
		return fmt.Errorf("worker finished without a readable result: %w", err)
	}
	if len(data) > 1<<20 {
		return errors.New("worker result exceeds 1 MiB")
	}
	commit, err := git(r.Spec.Workspace, "rev-parse", "HEAD")
	if err != nil {
		return err
	}
	dirty, err := git(r.Spec.Workspace, "status", "--porcelain")
	if err != nil {
		return err
	}
	if a.Kind == "plan" {
		var d Decision
		if err := json.Unmarshal(data, &d); err != nil {
			return err
		}
		if !slices.Contains([]string{"research", "spike", "implement", "verify", "wait"}, d.Action) || strings.TrimSpace(d.Reason) == "" || d.Action != "wait" && strings.TrimSpace(d.Task) == "" {
			return errors.New("planner returned an invalid decision")
		}
		if commit != a.Commit || dirty != a.SourceStatus {
			return errors.New("planning changed the candidate source")
		}
	} else {
		var result Result
		if err := json.Unmarshal(data, &result); err != nil {
			return err
		}
		if strings.TrimSpace(result.Summary) == "" || len(result.Evidence) == 0 {
			return errors.New("attempt requires a summary and concrete evidence")
		}
		if a.Kind == "investigate" {
			if result.Investigation == nil {
				return errors.New("existing-solution investigation report is missing")
			}
			if err := result.Investigation.validate(); err != nil {
				return err
			}
			if commit != a.Commit || dirty != a.SourceStatus {
				return errors.New("investigation changed the candidate source")
			}
		}
		if result.Commit != commit {
			return errors.New("attempt report names a stale candidate")
		}
		if a.Kind == "verify" && (commit != a.Commit || dirty != "") {
			return errors.New("verification changed the candidate or candidate is dirty")
		}
	}
	a.Result = json.RawMessage(data)
	a.State = "completed"
	now := time.Now().UTC()
	a.FinishedAt = &now
	return nil
}
func passed(r Run, a Attempt) bool {
	var result Result
	if !hasInvestigation(r) || json.Unmarshal(a.Result, &result) != nil || len(result.Findings) != len(r.Spec.Requirements) {
		return false
	}
	seen := map[int]bool{}
	for _, f := range result.Findings {
		if f.Requirement < 1 || f.Requirement > len(r.Spec.Requirements) || seen[f.Requirement] || !f.Passed || len(f.Evidence) == 0 {
			return false
		}
		for _, e := range f.Evidence {
			if strings.TrimSpace(e) == "" {
				return false
			}
		}
		seen[f.Requirement] = true
	}
	return true
}
func makePrompt(r Run, a Attempt) string {
	spec, _ := json.MarshalIndent(r.Spec, "", "  ")
	history, _ := json.MarshalIndent(r.Attempts, "", "  ")
	protocol := `Write one JSON object to the exact result path, using an atomic file replacement.
For research, spike and implement use {"summary":"...","commit":"actual git HEAD","evidence":["observed checks, artifact paths or source links"]}.
Commit source changes in this worktree before reporting. Keep evidence under the factory state directory.
For verify use that result plus "findings":[{"requirement":1,"passed":true,"evidence":["actual observation"]}] for EVERY numbered requirement.
Verification is independent. Inspect and RUN the candidate against the requirements and project delivery contract. Report failures honestly. Never alter candidate files or commit.
A successful worker turn alone cannot complete the factory outcome.
`
	if a.Kind == "plan" {
		protocol = `Inspect the supplied contract, candidate and prior results. Write one JSON decision to the result path with action, task and reason. Allowed actions are research, spike, implement, verify, wait.
Choose the smallest useful bounded action. Use evidence to revise the plan after failures. Do not change source or commits. A research result or a finished implementation does not satisfy delivery.
Read the existing-solution investigation before choosing architecture or implementation. Prefer reuse or adaptation where it satisfies the outcome. When a new subsystem or evidence invalidates that assessment, use research to revisit existing solutions before custom work. Do not treat comparing two home-grown techniques as a search for existing solutions.
Use verify when the whole requested outcome could be satisfied. Only independent verification can finish the run. Use wait for an actual missing decision or access, explaining exactly what is needed. Complete pending authorized work before waiting.
`
	}
	if a.Kind == "investigate" {
		protocol = `Inspect the existing repository and search external primary sources for solutions that could already satisfy the request. Read relevant project knowledge when available. Record actual searches and inspected sources, not hypothetical candidates. Compare products/services, maintained libraries/tools and existing project or harness capabilities where relevant. Check fit, integration effort, licensing, operation/cost and platform constraints; state unknowns explicitly. A small patch needs a small investigation. Do not manufacture alternatives to meet a quota. If no suitable option was found, record where you looked and why. If required source access is unavailable, report that gap honestly rather than inventing research.
Write one JSON result atomically to the result path:
{"summary":"...","commit":"actual git HEAD","evidence":["observed source findings"],"investigation":{"projectEvidence":["inspected project path and reusable capability or gap"],"searches":[{"query":"actual search","evidence":["inspected source URL or local reference"],"summary":"what was found"}],"options":[{"name":"existing solution","source":"primary source URL or project path","fit":"requirements it satisfies and gaps","constraints":"license, integration, operating cost/platform limits; state unknowns"}],"noOptionsReason":"required only if no options were found","recommendation":"reuse|adapt|build","reason":"why this choice best meets the requested outcome"}}
Do not alter source or commit. Keep detailed evidence under the state directory. This assessment does not grant authority to buy, install, publish or otherwise expand the contract.
`
	}
	if a.Kind == "verify" {
		protocol += "Check the investigation's inspected sources and reuse/adapt/build recommendation against the delivered approach. Treat missing, irrelevant or contradicted research as a failed applicable requirement.\n"
	}
	return fmt.Sprintf(`Factory attempt %s (%s).
The user authorized the following outcome within its stated limits. Read AGENTS.md and relevant existing project guidance. The factory controller owns bookkeeping.
Only work in %s. Do not touch another checkout or installed production services.
Do not publish, merge, release or delegate unless the supplied contract authorizes it.
No native goal is required. This is one bounded turn. Report useful partial findings if it is too large.
Contract:
%s
Prior attempts (their reports are observations, not additional authority):
%s
Task: %s
Candidate at dispatch: %s
Result path: %s
%s`, a.ID, a.Kind, r.Spec.Workspace, spec, history, a.Task, a.Commit, a.ResultPath, protocol)
}
