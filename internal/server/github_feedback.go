package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
)

type githubFeedbackInput struct {
	ClientRef    string   `json:"client_ref"`
	Kind         string   `json:"kind"`
	Title        string   `json:"title"`
	Summary      string   `json:"summary"`
	Impact       string   `json:"impact"`
	Observed     string   `json:"observed"`
	Expected     string   `json:"expected"`
	Reproduction []string `json:"reproduction"`
	Environment  string   `json:"environment"`
	Acceptance   []string `json:"acceptance_checks"`
	Suggestions  string   `json:"design_suggestions"`
	Links        []string `json:"links"`
	Attachments  []string `json:"attachments"`
	Owner        string   `json:"owner"`
	Repo         string   `json:"repo"`
	Machine      string   `json:"machine,omitempty"`
}
type githubFeedbackReceipt struct {
	Hash    string    `json:"request_hash"`
	Marker  string    `json:"marker"`
	Status  string    `json:"status"`
	Detail  string    `json:"detail,omitempty"`
	Created time.Time `json:"created_at"`
	Number  int       `json:"number,omitempty"`
	URL     string    `json:"url,omitempty"`
	Title   string    `json:"title,omitempty"`
	Labels  []string  `json:"labels,omitempty"`
}

// Refuse obvious credential material rather than publishing it or echoing it in
// diagnostics. No transcript, environment dump, or local file is read implicitly.
var feedbackSecret = regexp.MustCompile(`(?i)(gh[pousr]_[a-z0-9_]{12,}|github_pat_[a-z0-9_]+|bearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY|(?:api[_-]?key|access[_-]?token|password|authorization)\s*[=:]\s*\S+)`)

func (in *githubFeedbackInput) markdown() (string, error) {
	if in.Owner == "" {
		in.Owner = "kenotron-ms"
	}
	if in.Repo == "" {
		in.Repo = "chiso"
	}
	if !validWorkGitHubRepoPart(in.Owner) || !validWorkGitHubRepoPart(in.Repo) || (in.Machine != "" && in.Machine != "local") {
		return "", fmt.Errorf("Choose a valid GitHub owner/repo on the local machine")
	}
	if strings.TrimSpace(in.ClientRef) == "" || len(in.ClientRef) > 200 || (in.Kind != "bug" && in.Kind != "feature") || strings.TrimSpace(in.Title) == "" || utf8.RuneCountInString(in.Title) > 160 || strings.ContainsAny(in.Title, "\r\n") || strings.TrimSpace(in.Summary) == "" || len(in.Acceptance) == 0 {
		return "", fmt.Errorf("Supply client_ref, kind (bug or feature), a concise single-line title, summary and meaningful acceptance_checks")
	}
	all, _ := json.Marshal(in)
	if len(all) > 48000 {
		return "", fmt.Errorf("Feedback exceeds 48 KB; publish a relevant attachment instead")
	}
	if feedbackSecret.Match(all) {
		return "", fmt.Errorf("Feedback appears to contain credentials; remove secrets before filing")
	}
	for _, link := range append(append([]string{}, in.Links...), in.Attachments...) {
		u, err := url.Parse(link)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || strings.ContainsAny(link, "\r\n<> ") {
			return "", fmt.Errorf("Links and attachments must be already published HTTPS URLs without embedded credentials")
		}
		for key := range u.Query() {
			k := strings.ToLower(key)
			if strings.Contains(k, "token") || strings.Contains(k, "secret") || strings.Contains(k, "signature") || k == "key" {
				return "", fmt.Errorf("Remove credential-bearing query parameters from links")
			}
		}
	}
	body := ""
	section := func(title, value string) {
		if strings.TrimSpace(value) == "" {
			value = "Unknown — not supplied."
		}
		body += "## " + title + "\n\n" + value + "\n\n"
	}
	section(map[string]string{"bug": "Problem", "feature": "Feature request"}[in.Kind], in.Summary)
	section("Impact", in.Impact)
	if in.Kind == "bug" {
		section("Observed behavior", in.Observed)
		section("Expected behavior", in.Expected)
	} else {
		section("Current behavior", in.Observed)
		section("Requested outcome", in.Expected)
	}
	steps := ""
	for i, step := range in.Reproduction {
		if strings.TrimSpace(step) == "" {
			return "", fmt.Errorf("Reproduction steps must not be blank")
		}
		steps += fmt.Sprintf("%d. %s\n", i+1, step)
	}
	section("Reproduction", steps)
	section("Environment and version", in.Environment)
	checks := ""
	for _, check := range in.Acceptance {
		if len(strings.TrimSpace(check)) < 12 {
			return "", fmt.Errorf("Supply concrete, observable acceptance checks")
		}
		checks += "- [ ] " + check + "\n"
	}
	section("Acceptance checks", checks)
	if in.Suggestions != "" {
		section("Design suggestions (proposed)", in.Suggestions)
	}
	if len(in.Links) > 0 {
		section("References", "- <"+strings.Join(in.Links, ">\n- <")+">")
	}
	if len(in.Attachments) > 0 {
		section("User-provided attachments", "- <"+strings.Join(in.Attachments, ">\n- <")+">")
	}
	return body, nil
}

// API response bodies and transport errors may contain credentials or supplied
// text. Return only allowlisted diagnostics and never forward GitHub's raw body.
func (s *Server) feedbackAPI(ctx context.Context, token, account, method, path string, input, output any) (int, error) {
	b := s.workInbox
	b.mu.Lock()
	until := b.RateUntil[account]
	if method == http.MethodPost && b.MutationNext[account].After(until) {
		until = b.MutationNext[account]
	}
	b.mu.Unlock()
	if time.Now().Before(until) {
		return 429, fmt.Errorf("GitHub rate budget paused; retry the identical client_ref after %s", until.UTC().Format(time.RFC3339))
	}
	var data []byte
	if input != nil {
		data, _ = json.Marshal(input)
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://api.github.com/"+path, bytes.NewReader(data))
	if err != nil {
		return 0, fmt.Errorf("Could not prepare GitHub request")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "Chiso-Feedback")
	resp, err := inboxHTTPClient.Do(req)
	if err != nil {
		return 0, fmt.Errorf("GitHub response unavailable; retry the identical client_ref to reconcile")
	}
	defer resp.Body.Close()
	b.mu.Lock()
	if pause := inboxRatePause(resp.Header, time.Now()); pause.After(b.RateUntil[account]) {
		b.RateUntil[account] = pause
	}
	if method == http.MethodPost {
		b.MutationNext[account] = time.Now().Add(time.Second)
	}
	_ = b.saveLocked()
	b.mu.Unlock()
	payload, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return 0, fmt.Errorf("GitHub response interrupted; retry the identical client_ref to reconcile")
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if output != nil && json.Unmarshal(payload, output) != nil {
			return 0, fmt.Errorf("GitHub returned an invalid receipt; retry the identical client_ref to reconcile")
		}
		return resp.StatusCode, nil
	}
	switch resp.StatusCode {
	case 401:
		return 401, fmt.Errorf("GitHub authentication expired; reconnect in Connections")
	case 429:
		return 429, fmt.Errorf("GitHub rate limited this request; wait and retry the identical client_ref")
	case 403:
		if resp.Header.Get("Retry-After") != "" || resp.Header.Get("X-RateLimit-Remaining") == "0" {
			return 429, fmt.Errorf("GitHub rate limited this request; wait and retry the identical client_ref")
		}
		return 403, fmt.Errorf("GitHub denied access; check repository Issues write permission in Connections")
	case 404:
		return 404, fmt.Errorf("GitHub repository or required chiso:work label unavailable; check destination and account access")
	case 422:
		return 422, fmt.Errorf("GitHub rejected the issue fields; check repository labels and issue permissions")
	default:
		return resp.StatusCode, fmt.Errorf("GitHub returned HTTP %d; retry the identical client_ref to reconcile", resp.StatusCode)
	}
}

func (s *Server) handleGitHubFeedback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !humanBrowserRequest(r) && !s.agentChatRequest(r) {
		http.Error(w, "Feedback requires authenticated local MCP access or a browser session", 403)
		return
	}
	var in githubFeedbackInput
	decoder := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&in) != nil {
		http.Error(w, "Invalid structured feedback", 400)
		return
	}
	body, err := in.markdown()
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	payload, _ := json.Marshal(in)
	digest := fmt.Sprintf("%x", sha256.Sum256(payload))
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(in.ClientRef)))
	s.workGitHubMu.Lock()
	defer s.workGitHubMu.Unlock()
	dir := filepath.Join(s.sdkChats.dir, "feedback")
	path := filepath.Join(dir, key+".json")
	receipt := githubFeedbackReceipt{Hash: digest, Marker: "<!-- chiso-feedback:" + key + " -->", Status: "prepared", Created: time.Now().UTC()}
	if data, e := os.ReadFile(path); e == nil {
		if json.Unmarshal(data, &receipt) != nil {
			http.Error(w, "Feedback receipt unreadable; restore it before retrying", 503)
			return
		}
		if receipt.Hash != digest {
			http.Error(w, "client_ref already belongs to different feedback; restore the original input or use a new ref for a new request", 409)
			return
		}
		if receipt.Status == "published" {
			writeSDKJSON(w, 200, receipt)
			return
		}
	} else if !os.IsNotExist(e) {
		http.Error(w, "Feedback receipt unavailable; restore access before retrying", 503)
		return
	}
	save := func() error {
		data, _ := json.Marshal(receipt)
		if e := os.MkdirAll(dir, 0700); e != nil {
			return e
		}
		return atomicfile.Write(path, data, 0600)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	token, account, err := inboxCredentials(ctx, "")
	if err != nil {
		http.Error(w, "Connect GitHub in Connections and retry the identical client_ref", 401)
		return
	}
	base := "repos/" + in.Owner + "/" + in.Repo
	published := func(issue workGitHubIssue) bool {
		var labels []struct {
			Name string `json:"name"`
		}
		_ = json.Unmarshal(issue.Labels, &labels)
		receipt.Labels = []string{}
		hasLabel := false
		for _, l := range labels {
			receipt.Labels = append(receipt.Labels, l.Name)
			hasLabel = hasLabel || l.Name == "chiso:work"
		}
		if issue.Number <= 0 || issue.ID <= 0 || !hasLabel {
			return false
		}
		receipt.Status = "published"
		receipt.Detail = ""
		receipt.Number = issue.Number
		receipt.Title = issue.Title
		receipt.URL = fmt.Sprintf("https://github.com/%s/%s/issues/%d", in.Owner, in.Repo, issue.Number)
		return true
	}
	if receipt.Status == "uncertain" {
		// List the durable issue collection directly (not eventually consistent search).
		var match *workGitHubIssue
		receipt.Detail = "No matching issue is visible yet; retry this client_ref to reconcile. No additional create will be sent."
		for page := 1; page <= 10; page++ {
			var issues []workGitHubIssue
			_, err = s.feedbackAPI(ctx, token, account, http.MethodGet, base+"/issues?state=all&sort=created&direction=desc&per_page=100&page="+fmt.Sprint(page), nil, &issues)
			if err != nil {
				receipt.Detail = err.Error()
				break
			}
			for _, issue := range issues {
				if len(issue.PullRequest) == 0 && strings.HasSuffix(strings.TrimSpace(issue.Body), receipt.Marker) {
					if match != nil {
						receipt.Detail = "Multiple matching GitHub issues; inspect them before continuing"
						writeSDKJSON(w, 200, receipt)
						return
					}
					copy := issue
					match = &copy
				}
			}
			if len(issues) < 100 {
				break
			}
		}
		if match != nil && err == nil && published(*match) {
			if save() != nil {
				http.Error(w, "GitHub issue found but receipt could not be saved; retry identical input", 503)
				return
			}
			writeSDKJSON(w, 200, receipt)
			return
		}
		if receipt.Detail == "" {
			receipt.Detail = "Creation outcome remains uncertain. No new issue was created. Inspect GitHub and this receipt; reuse this client_ref for reconciliation."
		}
		_ = save()
		writeSDKJSON(w, 200, receipt)
		return
	}
	// Verify the label before admitting a mutation. GitHub may silently omit labels
	// when the account cannot apply them; the returned receipt is checked as well.
	if _, err = s.feedbackAPI(ctx, token, account, http.MethodGet, base+"/labels/chiso%3Awork", nil, nil); err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	receipt.Status = "uncertain"
	receipt.Detail = "Issue creation admitted; reconcile this receipt before any retry"
	if save() != nil {
		http.Error(w, "Could not persist feedback receipt; no issue was created", 503)
		return
	}
	var issue workGitHubIssue
	status, err := s.feedbackAPI(ctx, token, account, http.MethodPost, base+"/issues", map[string]any{"title": in.Title, "body": body + receipt.Marker, "labels": []string{"chiso:work"}}, &issue)
	if err != nil {
		receipt.Detail = err.Error()
		// Only explicit rejection proves the POST did not create an issue.
		if status == 401 || status == 403 || status == 404 || status == 422 || status == 429 {
			receipt.Status = "prepared"
		}
	} else if !published(issue) {
		receipt.Detail = "GitHub returned an issue without the required label or a valid receipt; inspect repository permissions and reconcile"
	}
	if save() != nil {
		http.Error(w, "GitHub outcome could not be saved; retry identical input to reconcile", 503)
		return
	}
	writeSDKJSON(w, 200, receipt)
}
