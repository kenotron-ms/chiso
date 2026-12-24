package server

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/kenotron-ms/chiso/internal/atomicfile"
	"github.com/kenotron-ms/chiso/internal/githubapi"
)

var inboxHTTPClient = &http.Client{Timeout: 40 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	if req.URL.Scheme != "https" || req.URL.Host != "api.github.com" || len(via) > 5 {
		return fmt.Errorf("GitHub redirected outside its API; reconnect the source")
	}
	return nil
}}

// Inbox providers own retrieval only. Work owns execution and canonical identity.
// GitHub is the first provider; no provider marker promises exclusive ownership.
type workInboxWork struct {
	ID        string `json:"id"`
	Reference string `json:"reference"`
	Title     string `json:"title"`
	Status    string `json:"status"`
}
type workInboxSource struct {
	ID             string            `json:"id"`
	Provider       string            `json:"provider"`
	Anonymous      bool              `json:"anonymous,omitempty"`
	AutoDiscovered bool              `json:"autoDiscovered,omitempty"`
	ProjectID      string            `json:"projectId"`
	Repository  string            `json:"repository"`
	Account     string            `json:"account"`
	Labels      string            `json:"labels"`
	Assignee    string            `json:"assignee"`
	ClaimLabel  string            `json:"claimLabel"`
	Revision    int               `json:"revision"`
	LastSync    time.Time         `json:"lastSync"`
	NextSync    time.Time         `json:"nextSync"`
	Error       string            `json:"error,omitempty"`
	AttentionID string            `json:"attentionId,omitempty"`
	Requests    int               `json:"requests"`
	CacheKey    string            `json:"cacheKey,omitempty"`
	CacheHits   int               `json:"cacheHits"`
	NotModified int               `json:"notModified"`
	Failures    int               `json:"failures"`
	Issues      []workGitHubIssue `json:"issues"`
}
type workInboxAcknowledgment struct {
	Claim     string    `json:"claim"`
	Error     string    `json:"error,omitempty"`
	Attempted time.Time `json:"attempted"`
}
type workInboxDisposition struct {
	Acknowledgments map[string]workInboxAcknowledgment `json:"acknowledgments,omitempty"`
	// Legacy fields are retained when loading development catalogs.

	Returned  bool      `json:"returned"`
	Attempted time.Time `json:"attempted"`
	Claim     string    `json:"claim"`
	Error     string    `json:"error,omitempty"`
}
type workInboxPage struct {
	ETag    string            `json:"etag"`
	Issues  []workGitHubIssue `json:"issues"`
	More    bool              `json:"more"`
	Fetched time.Time         `json:"fetched"`
}
type workInbox struct {
	mu sync.Mutex
	// Serializes all provider operations across tabs, sources and projects.
	syncMu       sync.Mutex
	path         string
	loadError    string
	Sources      map[string]*workInboxSource     `json:"sources"`
	Dispositions map[string]workInboxDisposition `json:"dispositions"`
	Pages        map[string]workInboxPage        `json:"pages"`
	MutationNext map[string]time.Time            `json:"mutationNext"`
	RateFailures map[string]int                  `json:"rateFailures"`
	RateUntil    map[string]time.Time            `json:"rateUntil"`
	AccountNext  map[string]time.Time            `json:"accountNext"`
	Events       []workInboxEvent                `json:"events"`
}

func loadWorkInbox(dir string) *workInbox {
	b := &workInbox{path: filepath.Join(dir, "work-inbox.json"), Sources: map[string]*workInboxSource{}, Dispositions: map[string]workInboxDisposition{}, Pages: map[string]workInboxPage{}, AccountNext: map[string]time.Time{}}
	if data, err := os.ReadFile(b.path); err == nil {
		if err = json.Unmarshal(data, b); err != nil {
			b.loadError = "Inbox catalog could not be read; restore work-inbox.json before making changes: " + err.Error()
			log.Print(b.loadError)
		}
	} else if !os.IsNotExist(err) {
		b.loadError = "Inbox catalog unavailable: " + err.Error()
		log.Print(b.loadError)
	}
	if b.Sources == nil {
		b.Sources = map[string]*workInboxSource{}
	}
	if b.Dispositions == nil {
		b.Dispositions = map[string]workInboxDisposition{}
	}
	if b.Pages == nil {
		b.Pages = map[string]workInboxPage{}
	}
	if b.MutationNext == nil {
		b.MutationNext = map[string]time.Time{}
	}
	if b.RateFailures == nil {
		b.RateFailures = map[string]int{}
	}
	if b.RateUntil == nil {
		b.RateUntil = map[string]time.Time{}
	}
	if b.AccountNext == nil {
		b.AccountNext = map[string]time.Time{}
	}
	return b
}
func (b *workInbox) saveLocked() error {
	if b.loadError != "" {
		return fmt.Errorf("%s", b.loadError)
	}
	for len(b.Pages) > 320 {
		var oldest string
		var date time.Time
		for key, page := range b.Pages {
			if oldest == "" || page.Fetched.Before(date) {
				oldest = key
				date = page.Fetched
			}
		}
		delete(b.Pages, oldest)
	}
	data, err := json.Marshal(b)
	if err != nil {
		return err
	}
	return atomicfile.Write(b.path, data, 0600)
}
func inboxKey(project string, issue int64) string {
	return project + ":" + strconv.FormatInt(issue, 10)
}
func inboxMarker(source workInboxSource) string { return source.Repository + ":" + source.ClaimLabel }
func inboxAcknowledgment(source workInboxSource, d workInboxDisposition) workInboxAcknowledgment {
	if ack, ok := d.Acknowledgments[inboxMarker(source)]; ok {
		return ack
	}
	if d.Acknowledgments == nil && d.Claim != "" {
		return workInboxAcknowledgment{Claim: d.Claim, Error: d.Error, Attempted: d.Attempted}
	}
	return workInboxAcknowledgment{Claim: "local"}
}
func inboxPrefix(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	value = value[:limit]
	for !utf8.ValidString(value) {
		value = value[:len(value)-1]
	}
	return value
}
func (s *Server) inboxLoop(ctx context.Context) {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	var lastDiscover time.Time
	for {
		if time.Since(lastDiscover) >= 2*time.Minute {
			s.reconcileProjectGitHubSources(ctx)
			lastDiscover = time.Now()
		}
		// At most one due source per tick; restart catches up without a burst.
		b := s.workInbox
		b.mu.Lock()
		id := ""
		var earliest time.Time
		for key, source := range b.Sources {
			if b.loadError != "" || time.Now().Before(source.NextSync) {
				continue
			}
			if id == "" || source.NextSync.Before(earliest) {
				id = key
				earliest = source.NextSync
			}
		}
		b.mu.Unlock()
		if id != "" {
			s.syncInboxSource(ctx, id)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func parseGitHubRepoFromRemote(remote string) string {
	remote = strings.TrimSpace(remote)
	remote = strings.TrimSuffix(remote, ".git")
	var rest string
	switch {
	case strings.HasPrefix(remote, "https://github.com/"):
		rest = strings.TrimPrefix(remote, "https://github.com/")
	case strings.HasPrefix(remote, "http://github.com/"):
		rest = strings.TrimPrefix(remote, "http://github.com/")
	case strings.HasPrefix(remote, "ssh://git@github.com/"):
		rest = strings.TrimPrefix(remote, "ssh://git@github.com/")
	case strings.HasPrefix(remote, "git@github.com:"):
		rest = strings.TrimPrefix(remote, "git@github.com:")
	default:
		return ""
	}
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) != 2 || !validWorkGitHubRepoPart(parts[0]) || !validWorkGitHubRepoPart(parts[1]) {
		return ""
	}
	return parts[0] + "/" + parts[1]
}

func detectProjectGitHubRepo(ctx context.Context, path string) string {
	if strings.TrimSpace(path) == "" {
		return ""
	}
	cmdCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(cmdCtx, "git", "-C", path, "remote", "get-url", "origin").Output()
	if err != nil {
		return ""
	}
	return parseGitHubRepoFromRemote(string(out))
}

func (s *Server) reconcileProjectGitHubSources(ctx context.Context) {
	if s.workInbox == nil || s.sdkChats == nil {
		return
	}
	s.sdkChats.mu.Lock()
	type projectInfo struct{ id, path string }
	projects := make([]projectInfo, 0, len(s.sdkChats.projects))
	for _, p := range s.sdkChats.projects {
		if p != nil && !p.ManagedFolder && strings.TrimSpace(p.Path) != "" {
			projects = append(projects, projectInfo{id: p.ID, path: p.Path})
		}
	}
	s.sdkChats.mu.Unlock()

	discovered := make(map[string]string, len(projects))
	for _, p := range projects {
		if repo := detectProjectGitHubRepo(ctx, p.path); repo != "" {
			discovered[p.id] = repo
		}
	}
	if len(discovered) == 0 {
		return
	}

	b := s.workInbox
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.loadError != "" {
		return
	}
	changed := false
	for projectID, repo := range discovered {
		if len(b.Sources) >= 32 {
			break
		}
		exists := false
		for _, src := range b.Sources {
			if src.ProjectID == projectID && strings.EqualFold(src.Repository, repo) {
				exists = true
				break
			}
		}
		if exists {
			continue
		}
		id := fmt.Sprintf("auto-%x", sha256.Sum256([]byte(projectID+":"+strings.ToLower(repo))))[:20]
		b.Sources[id] = &workInboxSource{
			ID:             id,
			Provider:       "github",
			AutoDiscovered: true,
			ProjectID:      projectID,
			Repository:     repo,
			Labels:         "chiso:work",
			Revision:       1,
		}
		changed = true
	}
	if changed {
		_ = b.saveLocked()
	}
}

func (s *Server) handleWorkInboxSync(w http.ResponseWriter, r *http.Request) {
	if !humanBrowserRequest(r) && !s.agentChatRequest(r) {
		http.Error(w, "GitHub sync requires a browser or agent session", http.StatusForbidden)
		return
	}
	var req struct {
		ProjectID  string `json:"projectId"`
		Repository string `json:"repository"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&req)
	req.ProjectID = strings.TrimSpace(req.ProjectID)
	req.Repository = strings.TrimSpace(req.Repository)

	s.reconcileProjectGitHubSources(r.Context())

	b := s.workInbox
	b.mu.Lock()
	var ids []string
	for id, src := range b.Sources {
		if src == nil || src.Provider != "github" {
			continue
		}
		if req.ProjectID != "" && src.ProjectID != req.ProjectID {
			continue
		}
		if req.Repository != "" && !strings.EqualFold(src.Repository, req.Repository) {
			continue
		}
		// Reset NextSync so this explicit sync runs immediately (still ETag-cached & rate-gated).
		src.NextSync = time.Time{}
		ids = append(ids, id)
	}
	b.mu.Unlock()

	for _, id := range ids {
		s.syncInboxSource(r.Context(), id)
	}

	b.mu.Lock()
	sources := make([]workInboxSource, 0, len(ids))
	for _, id := range ids {
		if src := b.Sources[id]; src != nil {
			sources = append(sources, *src)
		}
	}
	b.mu.Unlock()
	writeSDKJSON(w, http.StatusOK, map[string]any{"sources": sources})
}
func inboxBrowser(w http.ResponseWriter, r *http.Request) bool {
	if !humanBrowserRequest(r) {
		http.Error(w, "Inbox changes require a browser session", 403)
		return false
	}
	return true
}
func (s *Server) handleWorkInbox(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	b := s.workInbox
	if b.loadError != "" {
		http.Error(w, b.loadError, 500)
		return
	}
	if r.Method == http.MethodGet {
		project := r.URL.Query().Get("project_id")
		h := s.sdkChats
		h.mu.Lock()
		links := map[int64]workInboxWork{}
		type original struct {
			issue      workGitHubIssue
			repository string
			inProject  bool
		}
		originals := map[int64]original{}
		canonical := map[int64]*sdkWorkItem{}
		for _, item := range h.workItems {
			if item.GitHubSource == nil {
				continue
			}
			current := canonical[item.GitHubSource.ID]
			if current == nil || item.CreatedAt.Before(current.CreatedAt) || (item.CreatedAt.Equal(current.CreatedAt) && item.ID < current.ID) {
				canonical[item.GitHubSource.ID] = item
			}
		}
		for id, item := range canonical {
			if item.GitHubOriginal != nil {
				originals[id] = original{*item.GitHubOriginal, item.GitHubSource.Owner + "/" + item.GitHubSource.Repo, slices.Contains(h.workProjectIDsLocked(item), project)}
			}
			links[id] = workInboxWork{ID: item.ID, Reference: item.Reference, Status: item.Status, Title: item.Title}
		}
		h.mu.Unlock()
		b.mu.Lock()
		defer b.mu.Unlock()
		sources := []map[string]any{}
		for _, source := range b.Sources {
			if source.ProjectID != project {
				continue
			}
			data, _ := json.Marshal(source)
			row := map[string]any{}
			_ = json.Unmarshal(data, &row)
			items := []map[string]any{}
			present := map[int64]bool{}
			rows := append([]workGitHubIssue(nil), source.Issues...)
			for _, issue := range source.Issues {
				present[issue.ID] = true
			}
			for id, original := range originals {
				if !present[id] && strings.EqualFold(original.repository, source.Repository) && (original.inProject || b.Dispositions[inboxKey(project, id)].Acknowledgments != nil || b.Dispositions[inboxKey(project, id)].Claim != "" || b.Dispositions[inboxKey(project, id)].Returned) {
					rows = append(rows, original.issue)
				}
			}
			slices.SortFunc(rows, func(a, b workGitHubIssue) int { return a.Number - b.Number })
			for _, issue := range rows {
				if len(issue.PullRequest) > 0 {
					continue
				}
				work, linked := links[issue.ID]
				d := b.Dispositions[inboxKey(project, issue.ID)]
				incoming := present[issue.ID] && issue.State != "closed" && (!linked || d.Returned)
				ack := inboxAcknowledgment(*source, d)
				claim := ack.Claim
				entry := map[string]any{"issue": issue, "incoming": incoming, "claim": claim, "claimError": ack.Error, "present": present[issue.ID]}
				if linked {
					entry["work"] = work
				}
				items = append(items, entry)
			}
			delete(row, "issues")
			delete(row, "cacheKey")
			row["items"] = items
			sources = append(sources, row)
		}
		slices.SortFunc(sources, func(a, b map[string]any) int {
			return strings.Compare(a["repository"].(string), b["repository"].(string))
		})
		writeSDKJSON(w, 200, map[string]any{"sources": sources})
		return
	}
	if !inboxBrowser(w, r) {
		return
	}
	var req workInboxSource
	if json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&req) != nil {
		http.Error(w, "Invalid source", 400)
		return
	}
	req = workInboxSource{ID: req.ID, Provider: req.Provider, ProjectID: req.ProjectID, Repository: req.Repository, Account: req.Account, Labels: req.Labels, Assignee: req.Assignee, ClaimLabel: req.ClaimLabel, Revision: req.Revision, Issues: []workGitHubIssue{}}
	req.Repository = strings.ToLower(strings.TrimSpace(req.Repository))
	parts := strings.Split(req.Repository, "/")
	if req.Provider != "github" || len(parts) != 2 || !validWorkGitHubRepoPart(parts[0]) || !validWorkGitHubRepoPart(parts[1]) || len(req.Labels) > 512 || len(req.ClaimLabel) > 100 || len(req.Account) > 100 || len(req.Assignee) > 100 {
		http.Error(w, "Choose GitHub, owner/repo and valid filters", 400)
		return
	}
	if (req.Account != "" && !validWorkGitHubRepoPart(req.Account)) || (req.Assignee != "" && req.Assignee != "*" && req.Assignee != "none" && !validWorkGitHubRepoPart(req.Assignee)) {
		http.Error(w, "Invalid GitHub account", 400)
		return
	}
	h := s.sdkChats
	h.mu.Lock()
	valid := h.projects[req.ProjectID] != nil
	h.mu.Unlock()
	if !valid {
		http.Error(w, "Choose a project", 422)
		return
	}
	b.syncMu.Lock()
	defer b.syncMu.Unlock()
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, source := range b.Sources {
		if source.ID != req.ID && source.ProjectID == req.ProjectID && strings.EqualFold(source.Repository, req.Repository) && source.Account == req.Account && source.Labels == req.Labels && source.Assignee == req.Assignee {
			http.Error(w, "This source is already saved", 409)
			return
		}
	}
	if req.ID != "" {
		old := b.Sources[req.ID]
		if old == nil {
			http.NotFound(w, r)
			return
		}
		if old.Revision != req.Revision || old.ProjectID != req.ProjectID {
			http.Error(w, "Source changed; refresh before saving", 409)
			return
		}
		if old.ClaimLabel != req.ClaimLabel {
			for _, issue := range old.Issues {
				key := inboxKey(old.ProjectID, issue.ID)
				d := b.Dispositions[key]
				if d.Acknowledgments == nil && d.Claim != "" {
					d.Acknowledgments = map[string]workInboxAcknowledgment{inboxMarker(*old): inboxAcknowledgment(*old, d)}
					b.Dispositions[key] = d
				}
			}
		}
		req.Revision++
		// Configuration edits do not prove an access gate was corrected. Keep
		// the incident identity until retrieval confirms success.
		req.AttentionID = old.AttentionID
		req.Requests = old.Requests
		req.NotModified = old.NotModified
		req.CacheHits = old.CacheHits
		if req.Repository == old.Repository && req.Labels == old.Labels && req.Assignee == old.Assignee && req.Account == old.Account {
			req.Issues = old.Issues
			req.CacheKey = old.CacheKey
			req.LastSync = old.LastSync
			req.NextSync = old.NextSync
			req.Error = old.Error
			req.Failures = old.Failures
		} else {
			req.Issues = []workGitHubIssue{}
		}
	} else {
		if len(b.Sources) >= 32 {
			http.Error(w, "Limit of 32 saved sources reached", 422)
			return
		}
		req.ID = sdkID()
		req.Revision = 1
		req.Issues = []workGitHubIssue{}
	}
	previous := b.Sources[req.ID]
	b.Sources[req.ID] = &req
	if err := b.saveLocked(); err != nil {
		if previous == nil {
			delete(b.Sources, req.ID)
		} else {
			b.Sources[req.ID] = previous
		}
		http.Error(w, err.Error(), 500)
		return
	}
	writeSDKJSON(w, 200, req)
}
func (s *Server) handleWorkInboxSource(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodDelete {
		if !inboxBrowser(w, r) {
			return
		}
	} else if !humanBrowserRequest(r) && !s.agentChatRequest(r) {
		http.Error(w, "Inbox refresh requires a browser or agent session", 403)
		return
	}
	id := r.PathValue("id")
	b := s.workInbox
	if r.Method == http.MethodDelete {
		b.syncMu.Lock()
		defer b.syncMu.Unlock()
		b.mu.Lock()
		defer b.mu.Unlock()
		old := b.Sources[id]
		if old == nil {
			http.NotFound(w, r)
			return
		}
		if r.URL.Query().Get("revision") != strconv.Itoa(old.Revision) {
			http.Error(w, "Source changed; refresh before removing", 409)
			return
		}
		previousEvents := slices.Clone(b.Events)
		if old.AttentionID != "" {
			b.eventLocked(workInboxEvent{Kind: "inbox.error", SourceID: id, ProjectID: old.ProjectID, Message: old.Repository + ": source removed", Severity: "error", IncidentID: old.AttentionID, Revision: 2, Resolved: true})
		}
		delete(b.Sources, id)
		// Cached source content and Work are retained; removal only disconnects retrieval.
		if err := b.saveLocked(); err != nil {
			b.Sources[id] = old
			b.Events = previousEvents
			http.Error(w, err.Error(), 500)
			return
		}
		writeSDKJSON(w, 200, map[string]bool{"removed": true})
		return
	}
	s.syncInboxSource(r.Context(), id)
	b.mu.Lock()
	defer b.mu.Unlock()
	source := b.Sources[id]
	if source == nil {
		http.NotFound(w, r)
		return
	}
	writeSDKJSON(w, 200, source)
}

// Resolve the account locally; credential rotation must not bypass that user's
// shared rate gate. Cache identities additionally include the credential hash.
func inboxCredentials(ctx context.Context, account string) (string, string, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	gh, err := githubDiscoveryBinary()
	if err != nil {
		return "", "github.com:" + strings.ToLower(account), fmt.Errorf("connect GitHub in Connections first")
	}
	env := githubEnvironment()
	if account == "" {
		cmd := exec.CommandContext(ctx, gh, "config", "get", "user", "--host", "github.com")
		cmd.Env = env
		data, e := cmd.Output()
		if e != nil {
			return "", "github.com:active", fmt.Errorf("GitHub account unavailable; reconnect in Connections")
		}
		account = strings.TrimSpace(string(data))
	}
	accountKey := "github.com:" + strings.ToLower(account)
	if !validWorkGitHubRepoPart(account) {
		return "", accountKey, fmt.Errorf("GitHub account unavailable; reconnect in Connections")
	}
	cmd := exec.CommandContext(ctx, gh, "auth", "token", "--hostname", "github.com", "--user", account)
	cmd.Env = env
	var output boundedTokenOutput
	cmd.Stdout, cmd.Stderr = &output, io.Discard
	err = cmd.Run()
	if err != nil || output.overflow {
		return "", accountKey, fmt.Errorf("GitHub account unavailable; reconnect in Connections")
	}
	token := strings.TrimSpace(string(output.data))
	if !githubapi.ValidToken(token) {
		return "", accountKey, fmt.Errorf("GitHub account unavailable; reconnect in Connections")
	}
	return token, accountKey, nil
}
func inboxDelay(header http.Header, now time.Time) time.Time {
	next := now.Add(time.Minute)
	if n, err := strconv.Atoi(header.Get("Retry-After")); err == nil && n > 0 {
		next = now.Add(time.Duration(n) * time.Second)
	} else if date, err := http.ParseTime(header.Get("Retry-After")); err == nil && date.After(next) {
		next = date
	}
	if remaining, err := strconv.Atoi(header.Get("X-RateLimit-Remaining")); err == nil && remaining < 100 {
		if epoch, err := strconv.ParseInt(header.Get("X-RateLimit-Reset"), 10, 64); err == nil && time.Unix(epoch, 0).After(next) {
			next = time.Unix(epoch, 0)
		}
	}
	if n, err := strconv.Atoi(header.Get("X-Poll-Interval")); err == nil && now.Add(time.Duration(n)*time.Second).After(next) {
		next = now.Add(time.Duration(n) * time.Second)
	}
	return next
}
func inboxRatePause(header http.Header, now time.Time) time.Time {
	remaining, err := strconv.Atoi(header.Get("X-RateLimit-Remaining"))
	if header.Get("Retry-After") != "" || (err == nil && remaining < 100) {
		return inboxDelay(header, now)
	}
	return time.Time{}
}
func inboxGitHubEndpoint(source workInboxSource, page int) string {
	query := url.Values{"state": {"all"}, "labels": {source.Labels}, "sort": {"created"}, "direction": {"asc"}, "per_page": {"100"}, "page": {strconv.Itoa(page)}}
	if source.Assignee != "" {
		query.Set("assignee", source.Assignee)
	}
	return "https://api.github.com/repos/" + source.Repository + "/issues?" + query.Encode()
}
func (s *Server) syncGitHubInboxSource(parent context.Context, id string) {
	b := s.workInbox
	b.syncMu.Lock()
	defer b.syncMu.Unlock()
	b.mu.Lock()
	ptr := b.Sources[id]
	if ptr == nil || time.Now().Before(ptr.NextSync) {
		b.mu.Unlock()
		return
	}
	source := *ptr
	previousRequests := source.Requests
	limited := false
	oldIDs := map[int64]bool{}
	for _, issue := range source.Issues {
		oldIDs[issue.ID] = true
	}
	b.mu.Unlock()
	ctx, cancel := context.WithTimeout(parent, 45*time.Second)
	defer cancel()
	token, accountKey, err := inboxCredentials(ctx, source.Account)
	if binary, e := githubDiscoveryBinary(); e == nil {
		ctx = githubapi.WithCLI(ctx, binary, githubEnvironment())
	}
	anonymous := false
	if err != nil {
		err = fmt.Errorf("Sign in with gh to sync GitHub issues")
	}
	credentialKey := fmt.Sprintf("%x", sha256.Sum256([]byte(token)))
	incoming := []workGitHubIssue{}
	interval := 2 * time.Minute
	next := time.Now().Add(interval)
	var cachedAt time.Time
	if err == nil {
		cacheKey := credentialKey + ":" + inboxGitHubEndpoint(source, 1)
		b.mu.Lock()
		if b.AccountNext[credentialKey].After(b.AccountNext[accountKey]) {
			b.AccountNext[accountKey] = b.AccountNext[credentialKey]
		}
		if b.RateUntil[credentialKey].After(b.RateUntil[accountKey]) {
			b.RateUntil[accountKey] = b.RateUntil[credentialKey]
		}
		// Reuse only a complete successful source snapshot, never partially fetched
		// pages. This works even while another query has exhausted the account gate.
		for _, other := range b.Sources {
			if other.CacheKey == cacheKey && other.Error == "" && !other.LastSync.IsZero() && time.Since(other.LastSync) < interval {
				incoming = other.Issues
				cachedAt = other.LastSync
				next = cachedAt.Add(interval)
				source.CacheHits++
				break
			}
		}
		source.CacheKey = cacheKey
		if cachedAt.IsZero() && time.Now().Before(b.AccountNext[accountKey]) {
			ptr.NextSync = b.AccountNext[accountKey]
			_ = b.saveLocked()
			b.mu.Unlock()
			return
		}
		b.mu.Unlock()
	}
	if err == nil && cachedAt.IsZero() {
		// Page caches include full bodies, so a 304 never loses issue content.
		for page := 1; page <= 10; page++ {
			endpoint := inboxGitHubEndpoint(source, page)
			key := credentialKey + ":" + endpoint
			b.mu.Lock()
			cached, exists := b.Pages[key]
			b.mu.Unlock()
			req, _ := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Accept", "application/vnd.github+json")
			req.Header.Set("User-Agent", "Chiso-Inbox")
			if cached.ETag != "" {
				req.Header.Set("If-None-Match", cached.ETag)
			}
			response, e := githubapi.Do(ctx, inboxHTTPClient, req, accountKey)
			source.Requests++
			if e != nil {
				err = fmt.Errorf("GitHub unreachable; cached items retained")
				break
			}
			secondaryLimited := false
			if response.StatusCode == 403 && response.Header.Get("Retry-After") == "" && response.Header.Get("X-RateLimit-Remaining") != "0" {
				body, readErr := io.ReadAll(io.LimitReader(response.Body, 8<<20))
				response.Body.Close()
				if readErr != nil {
					err = fmt.Errorf("GitHub response interrupted; cached items retained")
					break
				}
				secondaryLimited = strings.Contains(strings.ToLower(string(body)), "rate limit")
				response.Body = io.NopCloser(bytes.NewReader(body))
			}
			if !secondaryLimited && (response.StatusCode == 401 || response.StatusCode == 403 && response.Header.Get("Retry-After") == "" && response.Header.Get("X-RateLimit-Remaining") != "0") {
				response.Body.Close()
				err = fmt.Errorf("GitHub authentication failed; sign in with gh to resume sync")
				break
			}
			data, e := io.ReadAll(io.LimitReader(response.Body, 8<<20))
			response.Body.Close()
			budgetHeaders := response.Header
			if anonymous {
				if n, e := strconv.Atoi(response.Header.Get("X-RateLimit-Remaining")); e == nil && n >= 10 {
					budgetHeaders = response.Header.Clone()
					budgetHeaders.Del("X-RateLimit-Remaining")
					budgetHeaders.Del("X-RateLimit-Reset")
				}
			}
			delay := inboxDelay(budgetHeaders, time.Now())
			b.mu.Lock()
			b.AccountNext[accountKey] = delay
			b.RateUntil[accountKey] = inboxRatePause(budgetHeaders, time.Now())
			b.mu.Unlock()
			if delay.After(next) {
				next = delay
			}
			if e != nil {
				err = e
				break
			}
			if response.StatusCode == 304 && exists {
				source.NotModified++
				cached.Fetched = time.Now()
				incoming = append(incoming, cached.Issues...)
			} else if response.StatusCode == 200 {
				var issues []workGitHubIssue
				if e = json.Unmarshal(data, &issues); e != nil {
					err = fmt.Errorf("GitHub returned invalid issue data")
					break
				}
				cached = workInboxPage{ETag: response.Header.Get("ETag"), Issues: issues, More: strings.Contains(response.Header.Get("Link"), `rel="next"`), Fetched: time.Now()}
				incoming = append(incoming, issues...)
			} else {
				if response.StatusCode == http.StatusTooManyRequests || (response.StatusCode == http.StatusForbidden && (response.Header.Get("Retry-After") != "" || strings.Contains(strings.ToLower(string(data)), "rate limit"))) {
					limited = true
					err = fmt.Errorf("GitHub rate limited retrieval (HTTP %d); waiting for the shared rate budget", response.StatusCode)
				} else if response.StatusCode == http.StatusUnauthorized {
					err = fmt.Errorf("GitHub authentication expired; reconnect in Connections")
				} else if response.StatusCode >= 500 || response.StatusCode == http.StatusRequestTimeout || response.StatusCode == http.StatusTooEarly {
					err = fmt.Errorf("GitHub temporarily unavailable (HTTP %d); cached Inbox items retained while retrieval retries", response.StatusCode)
				} else {
					err = fmt.Errorf("GitHub HTTP %d; check account permissions in Connections", response.StatusCode)
				}
				break
			}
			b.mu.Lock()
			b.Pages[key] = cached
			b.mu.Unlock()
			if !cached.More {
				break
			}
			if page == 10 {
				err = fmt.Errorf("Source exceeds 1,000 issues; narrow its labels or assignee filter")
			}
			reserve := 100
			if anonymous {
				reserve = 10
			}
			if remaining, e := strconv.Atoi(response.Header.Get("X-RateLimit-Remaining")); (e == nil && remaining < reserve) || response.Header.Get("Retry-After") != "" || delay.After(time.Now().Add(61*time.Second)) {
				err = fmt.Errorf("GitHub rate budget paused retrieval; cached items retained")
				break
			}
		}
	}
	if anonymous && next.Before(time.Now().Add(time.Hour)) {
		next = time.Now().Add(time.Hour)
	}
	if err != nil {
		source.Failures++
		backoff := time.Minute * time.Duration(1<<min(source.Failures, 6))
		if date := time.Now().Add(backoff); date.After(next) {
			next = date
		}
		source.Error = err.Error()
	} else {
		source.Failures = 0
		source.Error = ""
		source.LastSync = time.Now().UTC()
		if !cachedAt.IsZero() {
			source.LastSync = cachedAt
		}
		source.Issues = incoming
	}
	source.NextSync = next
	processed := map[int64]bool{}
	h := s.sdkChats
	h.mu.Lock()
	for _, item := range h.workItems {
		if item.GitHubSource != nil {
			processed[item.GitHubSource.ID] = true
		}
	}
	h.mu.Unlock()
	b.mu.Lock()
	defer b.mu.Unlock()
	if limited {
		b.RateFailures[accountKey]++
		until := time.Now().Add(time.Minute * time.Duration(1<<min(b.RateFailures[accountKey], 6)))
		if until.After(next) {
			next = until
		}
		if next.After(b.RateUntil[accountKey]) {
			b.RateUntil[accountKey] = next
		}
	} else if err == nil && source.Requests > previousRequests {
		b.RateFailures[accountKey] = 0
	}
	source.NextSync = next
	source.Anonymous = anonymous
	b.Sources[id] = &source
	if err != nil && next.After(b.AccountNext[accountKey]) {
		b.AccountNext[accountKey] = next
	}
	if source.Error != "" && !limited && source.AttentionID == "" && inboxNeedsAttention(source.Error) {
		source.AttentionID = "inbox-access:" + sdkID()
		b.eventLocked(workInboxEvent{Kind: "inbox.error", SourceID: id, ProjectID: source.ProjectID, Message: source.Repository + ": " + source.Error, Severity: "error", IncidentID: source.AttentionID, Revision: 1})
	}
	if source.Error == "" {
		added := 0
		for _, issue := range incoming {
			if !oldIDs[issue.ID] && issue.State != "closed" && len(issue.PullRequest) == 0 && (!processed[issue.ID] || b.Dispositions[inboxKey(source.ProjectID, issue.ID)].Returned) {
				added++
			}
		}
		if added > 0 {
			b.eventLocked(workInboxEvent{Kind: "inbox.arrivals", SourceID: id, ProjectID: source.ProjectID, Message: fmt.Sprintf("%d incoming issues in %s", added, source.Repository), Severity: "success", Count: added})
		}
		if source.AttentionID != "" {
			b.eventLocked(workInboxEvent{Kind: "inbox.error", SourceID: id, ProjectID: source.ProjectID, Message: source.Repository + ": access restored", Severity: "error", IncidentID: source.AttentionID, Revision: 2, Resolved: true})
			source.AttentionID = ""
		}
	}
	if e := b.saveLocked(); e != nil {
		source.Error = "Could not persist Inbox: " + e.Error()
		log.Print(source.Error)
	}
}

func isTrustedGitHubIssueAuthor(issue workGitHubIssue, accountLogin string) bool {
	if accountLogin != "" && strings.EqualFold(strings.TrimSpace(issue.User.Login), strings.TrimSpace(accountLogin)) {
		return true
	}
	switch strings.ToUpper(strings.TrimSpace(issue.AuthorAssociation)) {
	case "OWNER", "MEMBER", "COLLABORATOR":
		return true
	default:
		return false
	}
}

// autoAdmitGitHubInboxSource automatically creates and schedules Work items for
// open chiso:work GitHub issues authored by the signed-in gh user or a trusted
// repo collaborator/owner, so filing an issue starts execution with zero clicks.
func (s *Server) autoAdmitGitHubInboxSource(ctx context.Context, id string) {
	b := s.workInbox
	if b == nil || s.sdkChats == nil {
		return
	}
	b.mu.Lock()
	src := b.Sources[id]
	if src == nil || src.Error != "" || src.Anonymous || src.Provider != "github" {
		b.mu.Unlock()
		return
	}
	copySource := *src
	issues := slices.Clone(src.Issues)
	b.mu.Unlock()

	parts := strings.Split(copySource.Repository, "/")
	if len(parts) != 2 || copySource.ProjectID == "" {
		return
	}

	// Respect project pause; never auto-start while the user paused Work.
	h := s.sdkChats
	h.mu.Lock()
	project := h.projects[copySource.ProjectID]
	paused := project == nil || project.WorkPaused
	h.mu.Unlock()
	if paused {
		return
	}

	// Resolve authenticated gh login for author trust verification.
	accountLogin := copySource.Account
	if accountLogin == "" {
		if _, login, err := inboxCredentials(ctx, ""); err == nil {
			accountLogin = login
		}
	}

	for _, issue := range issues {
		if issue.State != "open" || len(issue.PullRequest) > 0 {
			continue
		}
		if !isTrustedGitHubIssueAuthor(issue, accountLogin) {
			continue
		}
		key := inboxKey(copySource.ProjectID, issue.ID)
		b.mu.Lock()
		returned := b.Dispositions[key].Returned
		b.mu.Unlock()
		if returned {
			continue
		}
		h.mu.Lock()
		existing := h.canonicalGitHubWorkLocked(issue.ID)
		h.mu.Unlock()
		if existing != nil {
			continue
		}

		issueCopy := issue
		github := workGitHubSource{ID: issue.ID, Owner: parts[0], Repo: parts[1], Number: issue.Number}
		title := inboxPrefix(issue.Title, 200)
		brief := inboxPrefix(issue.Body, 32000)
		if strings.TrimSpace(brief) == "" {
			brief = title
		}
		payload, _ := json.Marshal(map[string]any{
			"clientRef":      "github:" + key,
			"mode":           "scheduled",
			"title":          title,
			"brief":          brief,
			"source":         github.url(),
			"projectIds":     []string{copySource.ProjectID},
			"labels":         workGitHubIssueLabels(issueCopy),
			"githubSource":   github,
			"githubOriginal": &issueCopy,
			"goalCondition":  "## Outcome\nComplete the requested task in " + github.url() + ", verify it, and deliver per the project's AGENTS.md contract.\n\n## Scope\nFollow the issue's stated intent and acceptance criteria. Record concrete verification evidence in Work. If blocked on a genuine decision or missing access, record the blocker and stop.",
		})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "/api/sdk-work", bytes.NewReader(payload))
		if err != nil {
			continue
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		admission := &inboxAdmission{header: http.Header{}}
		s.handleSDKWork(admission, req)
		if admission.status >= 400 {
			log.Printf("auto-admit GitHub issue %s#%d: HTTP %d: %s", copySource.Repository, issue.Number, admission.status, strings.TrimSpace(admission.String()))
			continue
		}
		var item sdkWorkItem
		if json.Unmarshal(admission.Bytes(), &item) != nil || item.ID == "" {
			continue
		}
		h.mu.Lock()
		if current := h.workItems[item.ID]; current != nil && current.GitHubOriginal == nil {
			copyItem := *current
			copyItem.GitHubOriginal = &issueCopy
			_ = h.saveWorkLocked(&copyItem)
		}
		h.mu.Unlock()

		b.mu.Lock()
		d := b.Dispositions[key]
		d.Returned = false
		if d.Acknowledgments == nil {
			d.Acknowledgments = map[string]workInboxAcknowledgment{}
		}
		d.Acknowledgments[inboxMarker(copySource)] = inboxAcknowledgment(copySource, d)
		b.Dispositions[key] = d
		b.eventLocked(workInboxEvent{
			Kind:      "inbox.auto_started",
			SourceID:  id,
			ProjectID: copySource.ProjectID,
			Message:   fmt.Sprintf("Auto-started %s for %s#%d", item.Reference, copySource.Repository, issue.Number),
			Severity:  "success",
		})
		_ = b.saveLocked()
		b.mu.Unlock()
	}
}

// Captures the canonical Work admission response; a lost response is reconciled
// by the same durable GitHub issue/project identity on the next request.
type inboxAdmission struct {
	header http.Header
	status int
	bytes.Buffer
}

func (w *inboxAdmission) Header() http.Header  { return w.header }
func (w *inboxAdmission) WriteHeader(code int) { w.status = code }
func (s *Server) handleGitHubInboxItem(w http.ResponseWriter, r *http.Request) {
	if !inboxBrowser(w, r) {
		return
	}
	b := s.workInbox
	b.mu.Lock()
	source := b.Sources[r.PathValue("id")]
	if source == nil {
		b.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	copySource := *source
	b.mu.Unlock()
	issueID, _ := strconv.ParseInt(r.PathValue("issue"), 10, 64)
	var issue *workGitHubIssue
	for _, row := range copySource.Issues {
		if row.ID == issueID && len(row.PullRequest) == 0 {
			copy := row
			issue = &copy
			break
		}
	}
	if issue == nil {
		http.Error(w, "Issue is not in this source; refresh Inbox", 404)
		return
	}
	key := inboxKey(copySource.ProjectID, issue.ID)
	action := r.PathValue("action")
	if (action == "return" || action == "start") && issue.State == "closed" {
		http.Error(w, "Reopen this issue on GitHub and refresh before returning or starting it", 409)
		return
	}
	if action == "return" {
		b.syncMu.Lock()
		defer b.syncMu.Unlock()
		b.mu.Lock()
		defer b.mu.Unlock()
		old := b.Dispositions[key]
		d := old
		d.Returned = true
		b.Dispositions[key] = d
		if err := b.saveLocked(); err != nil {
			b.Dispositions[key] = old
			http.Error(w, err.Error(), 500)
			return
		}
		writeSDKJSON(w, 200, map[string]string{"disposition": "incoming", "upstream": "Existing GitHub labels are retained"})
		return
	}
	if action != "start" && action != "claim" {
		http.NotFound(w, r)
		return
	}
	parts := strings.Split(copySource.Repository, "/")
	github := workGitHubSource{ID: issue.ID, Owner: parts[0], Repo: parts[1], Number: issue.Number}
	title := inboxPrefix(issue.Title, 200)
	brief := inboxPrefix(issue.Body, 32000)
	payload, _ := json.Marshal(map[string]any{"clientRef": "github:" + key, "title": title, "brief": brief, "source": github.url(), "projectIds": []string{copySource.ProjectID}, "labels": workGitHubIssueLabels(*issue), "githubSource": github, "githubOriginal": issue, "goalCondition": "## Outcome\nComplete the requested task in " + github.url() + " and record verification results in Work.\n\n## Scope\nUse the issue's stated acceptance criteria and leave issue closure to the user. If blocked, record the blocker with evidence and stop."})
	admission := &inboxAdmission{header: http.Header{}}
	request := r.Clone(r.Context())
	request.Method = http.MethodPost
	request.Body = io.NopCloser(bytes.NewReader(payload))
	s.handleSDKWork(admission, request)
	if admission.status >= 400 {
		http.Error(w, admission.String(), admission.status)
		return
	}
	var item sdkWorkItem
	if json.Unmarshal(admission.Bytes(), &item) != nil || item.ID == "" {
		http.Error(w, "Work admission could not be confirmed; refresh before retrying", 502)
		return
	}
	// Keep the original complete source snapshot separately from editable Work text.
	h := s.sdkChats
	h.mu.Lock()
	current := h.workItems[item.ID]
	if current != nil && current.GitHubOriginal == nil {
		copy := *current
		copy.GitHubOriginal = issue
		if err := h.saveWorkLocked(&copy); err != nil {
			h.mu.Unlock()
			http.Error(w, "Work admitted; original source snapshot could not be saved: "+err.Error(), 500)
			return
		}
	}
	h.mu.Unlock()
	b.syncMu.Lock()
	defer b.syncMu.Unlock()
	b.mu.Lock()
	d := b.Dispositions[key]
	d.Returned = false
	ack := inboxAcknowledgment(copySource, d)
	if d.Acknowledgments == nil {
		d.Acknowledgments = map[string]workInboxAcknowledgment{}
	}
	d.Acknowledgments[inboxMarker(copySource)] = ack
	b.Dispositions[key] = d
	err := b.saveLocked()
	// A source removed or edited while admission was in flight cannot authorize
	// a later provider mutation using the previous configuration.
	currentSource := b.Sources[copySource.ID]
	acknowledge := currentSource != nil && currentSource.Revision == copySource.Revision
	b.mu.Unlock()
	if err != nil {
		http.Error(w, "Work admitted; disposition save failed: "+err.Error(), 500)
		return
	}
	if acknowledge && copySource.ClaimLabel != "" && ack.Claim != "upstream" && time.Since(ack.Attempted) >= time.Minute {
		ack.Attempted = time.Now().UTC()
		ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
		defer cancel()
		token, tokenKey, e := inboxCredentials(ctx, copySource.Account)
		b.mu.Lock()
		until := b.RateUntil[tokenKey]
		mutationNext := b.MutationNext[tokenKey]
		b.mu.Unlock()
		if time.Now().Before(until) {
			e = fmt.Errorf("GitHub rate budget paused acknowledgment until %s; local Work is retained", until.Format(time.RFC3339))
		}
		if e == nil && time.Now().Before(mutationNext) {
			timer := time.NewTimer(time.Until(mutationNext))
			select {
			case <-ctx.Done():
				e = ctx.Err()
			case <-timer.C:
			}
			timer.Stop()
		}
		if e == nil {
			body, _ := json.Marshal(map[string]any{"labels": []string{copySource.ClaimLabel}})
			req, _ := http.NewRequestWithContext(ctx, "POST", "https://api.github.com/repos/"+copySource.Repository+"/issues/"+strconv.Itoa(issue.Number)+"/labels", bytes.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Accept", "application/vnd.github+json")
			req.Header.Set("Content-Type", "application/json")
			if binary, e := githubDiscoveryBinary(); e == nil {
				ctx = githubapi.WithCLI(ctx, binary, githubEnvironment())
			}
			response, callErr := githubapi.Do(ctx, inboxHTTPClient, req, tokenKey)
			e = callErr
			b.mu.Lock()
			b.MutationNext[tokenKey] = time.Now().Add(time.Second)
			b.mu.Unlock()
			if response != nil {
				b.mu.Lock()
				b.RateUntil[tokenKey] = inboxRatePause(response.Header, time.Now())
				b.mu.Unlock()
				io.Copy(io.Discard, io.LimitReader(response.Body, 8192))
				response.Body.Close()
				if response.StatusCode >= 300 {
					e = fmt.Errorf("GitHub HTTP %d; local Work is retained. Check label permissions, then retry acknowledgment", response.StatusCode)
				}
			}
		}
		if e != nil {
			ack.Claim = "failed"
			retryAt := ack.Attempted.Add(time.Minute)
			if until.After(retryAt) {
				retryAt = until
			}
			ack.Error = e.Error() + ". Retry available after " + retryAt.Format(time.RFC3339)
		} else {
			ack.Claim = "upstream"
			ack.Error = ""
		}
		b.mu.Lock()
		d.Acknowledgments[inboxMarker(copySource)] = ack
		b.Dispositions[key] = d
		err = b.saveLocked()
		b.mu.Unlock()
		if err != nil {
			http.Error(w, "Work retained; acknowledgment status could not be saved", 500)
			return
		}
	}
	writeSDKJSON(w, 200, map[string]any{"work": item, "claim": ack.Claim, "claimError": ack.Error})
}

// Unknown/provider/read errors retain automatic sync and scoped diagnostics.
// Only explicit gates that name an action enter the attention event stream.
func inboxNeedsAttention(message string) bool {
	return recoveryNeedsAccess(message) || strings.Contains(message, "reconnect in Connections") || strings.Contains(message, "connect GitHub in Connections") || strings.Contains(message, "Source exceeds 1,000 issues") || strings.Contains(message, "GitHub HTTP 404")
}

// Preserve upstream Work classification when importing canonical or legacy
// sources. Canonical identity remains the provider-global GitHub issue ID.
func workGitHubIssueLabels(issue workGitHubIssue) []string {
	var labels []struct {
		Name string `json:"name"`
	}
	_ = json.Unmarshal(issue.Labels, &labels)
	out := []string{}
	for _, label := range labels {
		if label.Name == "chiso:work" || label.Name == "muxterm:work" {
			out = append(out, label.Name)
		}
	}
	return out
}
