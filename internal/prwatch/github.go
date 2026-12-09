// Package prwatch observes GitHub PR checks without invoking a model or agent.
package prwatch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type Target struct {
	Owner  string `json:"owner"`
	Repo   string `json:"repo"`
	Number int    `json:"number"`
}

var part = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)

func ParseTarget(raw string) (Target, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host != "github.com" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return Target{}, errors.New("use an https://github.com/owner/repo/pull/number URL")
	}
	p := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(p) != 4 || !part.MatchString(p[0]) || !part.MatchString(p[1]) || p[0] == "." || p[0] == ".." || p[1] == "." || p[1] == ".." || p[2] != "pull" {
		return Target{}, errors.New("invalid GitHub PR URL")
	}
	n, err := strconv.Atoi(p[3])
	if err != nil || n < 1 {
		return Target{}, errors.New("invalid PR number")
	}
	return Target{p[0], p[1], n}, nil
}
func (t Target) URL() string {
	return fmt.Sprintf("https://github.com/%s/%s/pull/%d", t.Owner, t.Repo, t.Number)
}

type Check struct {
	Name  string `json:"name"`
	State string `json:"state"`
}
type Observation struct {
	Head     string    `json:"head"`
	State    string    `json:"state"`
	Summary  string    `json:"summary"`
	Checks   []Check   `json:"checks,omitempty"`
	At       time.Time `json:"at"`
	Requests int       `json:"requests"`
}
type RulesCache struct {
	ETag string          `json:"etag,omitempty"`
	Body json.RawMessage `json:"body,omitempty"`
}
type ProviderError struct {
	Kind     string
	RetryAt  time.Time
	Terminal bool
}

func (e *ProviderError) Error() string { return "GitHub: " + e.Kind }

type Client struct {
	HTTP    *http.Client
	BaseURL string
	Token   string
	// BeforeRequest reserves the shared, persisted provider budget before any IO.
	BeforeRequest func() error
}

func (c *Client) request(ctx context.Context, method, path string, body []byte, etag string) ([]byte, http.Header, int, error) {
	if c.BeforeRequest != nil {
		if err := c.BeforeRequest(); err != nil {
			return nil, nil, 0, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.BaseURL, "/")+path, bytes.NewReader(body))
	if err != nil {
		return nil, nil, 0, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	client := c.HTTP
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, 0, &ProviderError{Kind: "offline"}
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, resp.Header, resp.StatusCode, &ProviderError{Kind: "response interrupted"}
	}
	if resp.StatusCode == 304 || resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return data, resp.Header, resp.StatusCode, nil
	}
	pe := &ProviderError{Kind: fmt.Sprintf("HTTP %d", resp.StatusCode)}
	now := time.Now().UTC()
	if v := resp.Header.Get("Retry-After"); v != "" {
		if sec, e := strconv.Atoi(v); e == nil {
			pe.RetryAt = now.Add(time.Duration(sec) * time.Second)
		} else if at, e := http.ParseTime(v); e == nil {
			pe.RetryAt = at
		}
	}
	if resp.StatusCode == 429 || resp.StatusCode == 403 && resp.Header.Get("X-RateLimit-Remaining") == "0" {
		pe.Kind = "rate limited"
		if sec, e := strconv.ParseInt(resp.Header.Get("X-RateLimit-Reset"), 10, 64); e == nil && time.Unix(sec, 0).After(pe.RetryAt) {
			pe.RetryAt = time.Unix(sec, 0)
		}
	}
	pe.Terminal = (resp.StatusCode == 401 || resp.StatusCode == 403 || resp.StatusCode == 404) && pe.RetryAt.IsZero() && pe.Kind != "rate limited"
	return nil, resp.Header, resp.StatusCode, pe
}

type contextNode struct {
	Type       string `json:"__typename"`
	Name       string `json:"name"`
	Context    string `json:"context"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	State      string `json:"state"`
	Required   *bool  `json:"isRequired"`
}
type pull struct {
	State   string `json:"state"`
	Head    string `json:"headRefOid"`
	Base    string `json:"baseRefName"`
	BaseRef *struct {
		Protection *struct {
			Required []string `json:"requiredStatusCheckContexts"`
		} `json:"branchProtectionRule"`
	} `json:"baseRef"`
	Commits struct {
		Nodes []struct {
			Commit struct {
				OID    string `json:"oid"`
				Rollup *struct {
					Contexts struct {
						Nodes []contextNode `json:"nodes"`
						Page  struct {
							More bool `json:"hasNextPage"`
						} `json:"pageInfo"`
					} `json:"contexts"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
}

func (c *Client) readPR(ctx context.Context, t Target) (*pull, error) {
	query := `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){state headRefOid baseRefName baseRef{branchProtectionRule{requiredStatusCheckContexts}} commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100){pageInfo{hasNextPage} nodes{__typename ... on CheckRun{name status conclusion isRequired(pullRequestNumber:$number)} ... on StatusContext{context state isRequired(pullRequestNumber:$number)}}}}}}}}}}`
	body, _ := json.Marshal(map[string]any{"query": query, "variables": map[string]any{"owner": t.Owner, "repo": t.Repo, "number": t.Number}})
	data, _, _, err := c.request(ctx, http.MethodPost, "/graphql", body, "")
	if err != nil {
		return nil, err
	}
	var result struct {
		Data struct {
			Repository *struct {
				PR *pull `json:"pullRequest"`
			} `json:"repository"`
		} `json:"data"`
		Errors []json.RawMessage `json:"errors"`
	}
	if json.Unmarshal(data, &result) != nil || len(result.Errors) > 0 || result.Data.Repository == nil || result.Data.Repository.PR == nil {
		return nil, &ProviderError{Kind: "unknown or inaccessible PR response"}
	}
	return result.Data.Repository.PR, nil
}
func classify(p *pull, required map[string]bool) Observation {
	o := Observation{Head: p.Head, At: time.Now().UTC(), State: "unknown", Summary: "Incomplete current-head check evidence"}
	if p.State == "CLOSED" || p.State == "MERGED" {
		o.State = strings.ToLower(p.State)
		o.Summary = "PR is " + o.State
		return o
	}
	if p.State != "OPEN" || p.Head == "" || p.BaseRef == nil || len(p.Commits.Nodes) != 1 {
		return o
	}
	commit := p.Commits.Nodes[0].Commit
	if commit.OID != p.Head || (commit.Rollup != nil && commit.Rollup.Contexts.Page.More) {
		return o
	}
	if p.BaseRef.Protection != nil {
		for _, name := range p.BaseRef.Protection.Required {
			required[name] = true
		}
	}
	states := map[string]string{}
	var nodes []contextNode
	if commit.Rollup != nil {
		nodes = commit.Rollup.Contexts.Nodes
	}
	for _, node := range nodes {
		if node.Required == nil {
			return o
		}
		name, state := node.Context, node.State
		if node.Type == "CheckRun" {
			name = node.Name
			state = node.Conclusion
			if node.Status != "COMPLETED" {
				state = "PENDING"
			}
		} else if node.Type != "StatusContext" {
			return o
		}
		if !*node.Required {
			continue
		}
		required[name] = true
		// Conflicting duplicate names cannot prove a required context succeeded.
		if old, exists := states[name]; exists && old != state {
			states[name] = "UNKNOWN"
		} else {
			states[name] = state
		}
	}
	if len(required) == 0 {
		o.State = "no-required-checks"
		o.Summary = "No required checks; success is not inferred"
		return o
	}
	names := make([]string, 0, len(required))
	for name := range required {
		names = append(names, name)
	}
	sort.Strings(names)
	o.State = "green"
	rank := 0
	for _, name := range names {
		state := states[name]
		kind, priority := "green", 0
		switch state {
		case "SUCCESS":
		case "PENDING", "QUEUED", "IN_PROGRESS", "EXPECTED", "WAITING":
			kind, priority = "pending", 1
		case "FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE":
			kind, priority = "failure", 2
		case "CANCELLED":
			kind, priority = "cancelled", 3
		case "":
			kind, priority = "missing", 4
		default:
			kind, priority = "unknown", 5
		}
		o.Checks = append(o.Checks, Check{Name: name, State: state})
		if priority > rank {
			rank = priority
			o.State = kind
		}
	}
	suffix := "s"
	if len(names) == 1 {
		suffix = ""
	}
	o.Summary = fmt.Sprintf("%d required check%s: %s", len(names), suffix, o.State)
	return o
}

// Observe uses effective branch rules as well as legacy branch protection.
// A second PR read confirms success on the same head before returning green.
func (c *Client) Observe(ctx context.Context, t Target, cache *RulesCache) (Observation, error) {
	o := Observation{At: time.Now().UTC(), State: "unknown"}
	p, err := c.readPR(ctx, t)
	o.Requests++
	if err != nil {
		return o, err
	}
	if p.State != "OPEN" {
		o = classify(p, map[string]bool{})
		o.Requests = 1
		return o, nil
	}
	required, err := c.readRules(ctx, t, p.Base, cache)
	o.Requests++
	if err != nil {
		return o, err
	}
	requests := o.Requests
	o = classify(p, required)
	o.Requests = requests
	if o.State != "green" {
		return o, nil
	}
	confirmed, err := c.readPR(ctx, t)
	o.Requests++
	if err != nil {
		return o, err
	}
	if confirmed.Head != p.Head || confirmed.Base != p.Base {
		o.State = "superseded"
		o.Summary = "PR head or base changed during confirmation"
		return o, nil
	}
	required, err = c.readRules(ctx, t, confirmed.Base, cache)
	o.Requests++
	if err != nil {
		return o, err
	}
	requests = o.Requests
	o = classify(confirmed, required)
	o.Requests = requests
	return o, nil
}

func (c *Client) readRules(ctx context.Context, t Target, base string, cache *RulesCache) (map[string]bool, error) {
	path := fmt.Sprintf("/repos/%s/%s/rules/branches/%s", t.Owner, t.Repo, url.PathEscape(base))
	data, headers, status, err := c.request(ctx, http.MethodGet, path, nil, cache.ETag)
	if err != nil {
		return nil, err
	}
	if status == 304 {
		data = cache.Body
	}
	var rules []struct {
		Type       string `json:"type"`
		Parameters struct {
			Checks []struct {
				Context string `json:"context"`
			} `json:"required_status_checks"`
		} `json:"parameters"`
	}
	if len(data) == 0 || json.Unmarshal(data, &rules) != nil || string(bytes.TrimSpace(data)) == "null" {
		return nil, &ProviderError{Kind: "unknown branch rules"}
	}
	if status != 304 {
		cache.Body = append(json.RawMessage(nil), data...)
		cache.ETag = headers.Get("ETag")
	}
	required := map[string]bool{}
	for _, rule := range rules {
		if rule.Type == "required_status_checks" {
			if len(rule.Parameters.Checks) == 0 {
				return nil, &ProviderError{Kind: "unknown required check rules"}
			}
			for _, check := range rule.Parameters.Checks {
				if check.Context == "" {
					return nil, &ProviderError{Kind: "unknown required check"}
				}
				required[check.Context] = true
			}
		}
	}

	return required, nil
}
