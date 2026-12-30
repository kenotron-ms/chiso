package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/kenotron-ms/chiso/internal/githubapi"
	"github.com/kenotron-ms/chiso/internal/identity"
)

const (
	// repo is the GitHub repository the release assets are published to. It
	// matches install.sh's REPO.
	repo = "kenotron-ms/chiso"

	// defaultAPIURL is the GitHub API endpoint install.sh uses to resolve the
	// latest tag.
	defaultAPIURL = "https://api.github.com/repos/" + repo + "/releases/latest"

	// downloadURLPrefix is the release-asset download URL form, used to
	// synthesize asset URLs when the release payload omits the assets array.
	downloadURLPrefix = "https://github.com/" + repo + "/releases/download/"

	// checksumsAsset is the sha256sum-format manifest published alongside the
	// tarballs (goreleaser's checksum.name_template).
	checksumsAsset = "checksums.txt"

	// binaryName is the file inside the tarball that becomes the installed
	// binary (goreleaser's builds[].binary).
	binaryName = "chiso"

	// apiURLEnv overrides the release-source endpoint. Set it to a URL that
	// serves the same GitHub release JSON contract to exercise the update path
	// against a stub instead of the live GitHub API. Empty or unset uses
	// defaultAPIURL.
	apiURLEnv = "MUXTERM_UPDATE_API_URL"
)

// apiClient talks to the release-metadata endpoint only. The payload is a few
// kilobytes of JSON, so a short timeout is right; asset downloads use their
// own, much longer, client (see apply.go).
var apiClient = &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 || req.URL.Scheme != via[0].URL.Scheme || req.URL.Host != via[0].URL.Host {
		return fmt.Errorf("release discovery redirected outside its origin")
	}
	return nil
}}

// Release is a published chiso release and its downloadable assets.
type Release struct {
	Anonymous bool              `json:"anonymous,omitempty"`
	Tag       string            // e.g. "v0.12.0"
	Assets    map[string]string // asset name -> download URL
}

// AssetName returns the release tarball name for the running platform, e.g.
// "chiso_linux_amd64.tar.gz".
func AssetName() string {
	return fmt.Sprintf("%s_%s_%s.tar.gz", binaryName, runtime.GOOS, runtime.GOARCH)
}

// apiURL returns the release-metadata endpoint, honoring the MUXTERM_UPDATE_API_URL override.
func apiURL() string {
	if u := identity.Getenv(apiURLEnv); u != "" {
		return u
	}
	return defaultAPIURL
}

// LatestRelease shares a persisted release and ETag across processes. A fresh
// cache returns without network I/O; an expired one is revalidated.
func LatestRelease(ctx context.Context) (*Release, error) {
	return LatestReleaseWithToken(ctx, "", false)
}

// LatestReleaseWithToken uses the explicitly supplied credential, or the user's
// environment for standalone callers. A selected credential is never retried
// with another credential or anonymously after rejection.
func LatestReleaseWithToken(ctx context.Context, token string, force bool) (*Release, error) {
	if token == "" {
		token = EnvironmentToken()
	}
	return LatestReleaseWithCredentials(ctx, token, "", force)
}

func EnvironmentToken() string {
	if token, set := os.LookupEnv("GH_TOKEN"); set {
		return strings.TrimSpace(token)
	}
	return strings.TrimSpace(os.Getenv("GITHUB_TOKEN"))
}

// LatestReleaseWithCredentials uses gh authentication when available, then a
// public anonymous check no more than hourly. It never switches user accounts.
// account is the stable github.com login, shared with Inbox's rate budget.
func LatestReleaseWithCredentials(ctx context.Context, token, account string, force bool) (*Release, error) {
	return latestReleaseForAccount(ctx, token, account, force)
}

func latestRelease(ctx context.Context, token string, force bool) (*Release, error) {
	return latestReleaseForAccount(ctx, token, "", force)
}

func latestReleaseForAccount(ctx context.Context, token, account string, force bool) (*Release, error) {
	endpoint := apiURL()
	return lockedReleaseCache(func(cache *releaseCache) (*Release, error) {
		// Last-known release data is public; retain it when credentials disappear.
		// Its ETag and freshness belong to a particular endpoint and credential.
		if !githubapi.ValidToken(token) {
			token = ""
		}
		key := githubapi.CredentialKey(token)
		if cache.URL != endpoint || cache.Credential != key {
			*cache = releaseCache{URL: endpoint, Auth: token != "", Credential: key, Release: cache.Release}
		}
		now := time.Now()
		if now.Before(cache.RetryAt) {
			return cache.Release, fmt.Errorf("GitHub rate budget paused; retry after %s", cache.RetryAt.UTC().Format(time.RFC3339))
		}
		// Coalesce concurrent/manual callers as well as automatic callers. Manual
		// checks may revalidate after one minute, never bypass a failure or rate gate.
		failureAge := failedCheckAge
		if !cache.Auth {
			failureAge = time.Hour
		}
		if cache.Error != "" && now.Sub(cache.AttemptedAt) < failureAge {
			return cache.Release, fmt.Errorf("%s", cache.Error)
		}
		age := authenticatedReleaseCacheAge
		if force {
			age = time.Minute
		}
		if !cache.Auth {
			age = time.Hour
		}
		if cache.Release != nil && !cache.CheckedAt.IsZero() && now.Sub(cache.CheckedAt) < age {
			return cache.Release, nil
		}
		requestToken := token
		parsed, err := url.Parse(endpoint)
		if err != nil || parsed.User != nil {
			return cache.Release, fmt.Errorf("invalid release discovery URL")
		}
		if strings.EqualFold(strings.TrimSuffix(parsed.Hostname(), "."), "api.github.com") && (parsed.Scheme != "https" || parsed.Host != "api.github.com") {
			return cache.Release, fmt.Errorf("invalid GitHub API override origin")
		}
		if parsed.Scheme != "https" || parsed.Host != "api.github.com" {
			// Custom feeds/fixtures are public. Never send the user's GitHub credential
			// to an override origin, including an API lookalike or a plaintext endpoint.
			requestToken = ""
		}
		rel, etag, remaining, reset, err := fetchLatestReleaseForAccount(ctx, endpoint, requestToken, account, cache.ETag, cache.Release)
		if errors.Is(err, errAuthentication) && requestToken != "" {
			// Rejected gh authentication may use the user's explicitly allowed slow
			// public fallback. Drop the credential and validator for that request.
			rel, etag, remaining, reset, err = fetchLatestReleaseForAccount(ctx, endpoint, "", "anonymous", "", nil)
			cache.Auth = false
		} else if requestToken == "" {
			cache.Auth = false
		}
		cache.AttemptedAt = time.Now()
		if err != nil {
			cache.Error = err.Error()
			if remaining == 0 {
				cache.RetryAt = reset
			}
			return cache.Release, err
		}
		rel.Anonymous = !cache.Auth
		cache.Release, cache.ETag, cache.CheckedAt, cache.Error = rel, etag, cache.AttemptedAt, ""
		cache.RetryAt = time.Time{}
		if remaining == 0 {
			cache.RetryAt = reset
		}
		return rel, nil
	})
}

var errAuthentication = errors.New("GitHub authentication rejected")

func fetchLatestRelease(ctx context.Context, url, token, etag string, cached *Release) (*Release, string, int, time.Time, error) {
	return fetchLatestReleaseForAccount(ctx, url, token, "", etag, cached)
}

func fetchLatestReleaseForAccount(ctx context.Context, url, token, account, etag string, cached *Release) (*Release, string, int, time.Time, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, etag, -1, time.Time{}, fmt.Errorf("build release request: %w", err)
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if etag != "" && cached != nil {
		req.Header.Set("If-None-Match", etag)
	}

	var resp *http.Response
	if req.URL.Scheme == "https" && req.URL.Host == "api.github.com" {
		resp, err = githubapi.Do(ctx, apiClient, req, account)
	} else {
		resp, err = apiClient.Do(req)
	}
	if err != nil {
		return nil, etag, -1, time.Time{}, fmt.Errorf("fetch latest release: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	remaining := -1
	if n, err := strconv.Atoi(resp.Header.Get("X-RateLimit-Remaining")); err == nil {
		remaining = n
	}
	reset := time.Time{}
	if unix, err := strconv.ParseInt(resp.Header.Get("X-RateLimit-Reset"), 10, 64); err == nil {
		reset = time.Unix(unix, 0).Add(time.Second)
	}
	// A secondary-limit 403 may omit both rate headers. Do not spend a
	// different budget merely because authentication was not the actual cause.
	if resp.StatusCode == http.StatusForbidden && remaining != 0 && resp.Header.Get("Retry-After") == "" {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
		if strings.Contains(strings.ToLower(string(body)), "rate limit") {
			remaining = 0
			if !reset.After(time.Now()) {
				reset = time.Now().Add(time.Minute)
			}
		}
	}
	if resp.StatusCode == http.StatusTooManyRequests || resp.Header.Get("Retry-After") != "" || (resp.StatusCode == http.StatusForbidden && remaining == 0) {
		remaining = 0
		retry := time.Now().Add(time.Minute)
		if seconds, e := strconv.Atoi(resp.Header.Get("Retry-After")); e == nil && seconds > 0 {
			retry = time.Now().Add(time.Duration(seconds) * time.Second)
		} else if date, e := http.ParseTime(resp.Header.Get("Retry-After")); e == nil && date.After(retry) {
			retry = date
		}
		if retry.After(reset) {
			reset = retry
		}
	}
	if remaining == 0 && !reset.After(time.Now()) {
		reset = time.Now().Add(time.Hour)
	}
	if resp.StatusCode == http.StatusNotModified {
		if cached == nil {
			return nil, etag, remaining, reset, fmt.Errorf("release endpoint returned 304 without a cached release")
		}
		if newETag := resp.Header.Get("ETag"); newETag != "" {
			etag = newETag
		}
		return cached, etag, remaining, reset, nil
	}

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden && remaining != 0 {
		return nil, etag, remaining, reset, fmt.Errorf("%w (HTTP %d); sign in with gh auth login", errAuthentication, resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, etag, remaining, reset, fmt.Errorf("fetch latest release: unexpected status %s", resp.Status)
	}

	var payload struct {
		TagName string `json:"tag_name"`
		Assets  []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
		} `json:"assets"`
	}
	// Cap the body: an override endpoint is not necessarily trustworthy about size.
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&payload); err != nil {
		return nil, etag, remaining, reset, fmt.Errorf("decode latest release: %w", err)
	}
	if payload.TagName == "" {
		return nil, etag, remaining, reset, fmt.Errorf("latest release has no tag_name")
	}

	rel := &Release{Tag: payload.TagName, Assets: make(map[string]string, len(payload.Assets)+2)}
	for _, a := range payload.Assets {
		if a.Name == "" || a.URL == "" {
			continue
		}
		rel.Assets[a.Name] = a.URL
	}
	if len(rel.Assets) == 0 {
		// No assets array: synthesize the two URLs this package needs from the
		// tag, using the documented release-download URL form.
		for _, name := range []string{AssetName(), checksumsAsset} {
			rel.Assets[name] = downloadURLPrefix + payload.TagName + "/" + name
		}
	}
	return rel, resp.Header.Get("ETag"), remaining, reset, nil
}

// Status is the self-update state of the running binary, as served by
// GET /api/update/status.
type Status struct {
	CurrentVersion  string `json:"currentVersion"`
	LastKnown       bool   `json:"lastKnown,omitempty"`
	Anonymous       bool   `json:"anonymous,omitempty"`
	LatestVersion   string `json:"latestVersion"` // leading "v" stripped; "" when unknown
	UpdateAvailable bool   `json:"updateAvailable"`
	CanUpdate       bool   `json:"canUpdate"`
	DevBuild        bool   `json:"devBuild"`
	Method          Method `json:"method"`
	Reason          string `json:"reason,omitempty"` // why not actionable
	Error           string `json:"error,omitempty"`  // release check failed
}

// Check resolves the current update status for the running binary. It never
// returns an error: a failed release lookup populates Error and leaves
// CanUpdate false, because a status endpoint that 500s on a flaky network is
// worse than one that reports "could not check".
//
// The resolved release is returned alongside the status so a caller that goes
// on to install it does not have to fetch it a second time. Two fetches would
// double GitHub API consumption and, if a release were published between them,
// would decide CanUpdate against one release and install a different one.
//
// The release is nil whenever no lookup happened or the lookup failed — a dev
// build or a populated Error. It is always non-nil when CanUpdate is true.
func Check(ctx context.Context, current string) (Status, *Release) {
	return CheckForServer(ctx, current, false)
}

// CheckForServer skips release lookups for unauthenticated development servers.
// The --no-auth switch is restricted to local, ephemeral instances.
func CheckForServer(ctx context.Context, current string, noAuth bool) (Status, *Release) {
	return CheckForServerWithToken(ctx, current, noAuth, "", false)
}

// CheckForServerWithToken allows the owner server to supply its connected
// GitHub account without storing a credential in the release cache.
func CheckForServerWithToken(ctx context.Context, current string, noAuth bool, token string, force bool) (Status, *Release) {
	return CheckForServerWithLookup(ctx, current, noAuth, func(ctx context.Context) (*Release, error) { return LatestReleaseWithToken(ctx, token, force) })
}

// CheckForServerWithLookup lets the local host resolve its selected account
// with the caller's gh account and hourly anonymous fallback policy.
func CheckForServerWithLookup(ctx context.Context, current string, noAuth bool, lookup func(context.Context) (*Release, error)) (Status, *Release) {
	method, reason := Platform()
	st := Status{CurrentVersion: current, Method: method}

	if noAuth || IsDev(current) || strings.HasSuffix(filepath.Base(os.Args[0]), ".test") ||
		identity.Getenv("MUXTERM_DEV_INSTANCE") == "1" ||
		identity.Getenv("MUXTERM_DISABLE_UPDATE_CHECK") == "1" || os.Getenv("CI") != "" {
		// Short-circuit before any network call. Development and ephemeral
		// instances must not spend the shared IP budget or install a release.
		st.DevBuild = true
		st.Reason = "Development build — updates are managed by your build, not by releases."
		return st, nil
	}

	rel, err := lookup(ctx)
	if err != nil {
		st.Error = err.Error()
		if rel != nil {
			st.Anonymous = rel.Anonymous
			if rel.Anonymous {
				st.Reason = "GitHub is not signed in; anonymous checks run at most hourly. Sign in with gh auth login for more frequent checks."
			}
			st.LatestVersion = strings.TrimPrefix(rel.Tag, "v")
			st.LastKnown = true
			st.Error += ". Last known release: " + rel.Tag + "."
		}
		return st, nil
	}

	st.Anonymous = rel.Anonymous
	if rel.Anonymous {
		st.Reason = "GitHub is not signed in; anonymous checks run at most hourly. Sign in with gh auth login for more frequent checks."
	}
	st.LatestVersion = strings.TrimPrefix(rel.Tag, "v")
	st.UpdateAvailable = Newer(current, rel.Tag)
	st.CanUpdate = st.UpdateAvailable && (method == MethodBinary || method == MethodHomebrew)
	if st.UpdateAvailable && !st.CanUpdate {
		st.Reason = reason
	}
	return st, rel
}
