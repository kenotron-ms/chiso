# GitHub discovery through gh

Inbox and release discovery prefer the user’s signed-in `gh` account and use
`gh api` when available. When gh is missing, signed out or its authentication is
rejected, public reads fall back anonymously at most once hourly. There is no
shared publisher token. Public pinned downloads remain available without login.

## Call-site audit

| Entry point | Credential and budget boundary |
| --- | --- |
| Inbox automatic/manual retrieval and claim labels (`work_inbox.go`) | Managed or installed `gh`, fixed `github.com` host and configured source account; inherited token/host overrides are removed. `gh api --include` preserves response headers and page ETags. Missing/rejected authentication selects the shared hourly public-read gate. Label changes still require authentication. |
| Host automatic updates, About status/manual checks, apply preflight (`update_handler.go`, `automatic_update.go`) | Enabled Connections account wins. Otherwise the active gh account or explicit `GH_TOKEN`/`GITHUB_TOKEN` supplies authentication. `gh api` is preferred; signed-out discovery uses the shared hourly public gate. |
| Native Mac automatic/manual checks (`desktop/update_darwin.go`) | Wails metadata request delegates to local `/api/update/metadata`; the host owns credential selection and the same cache/budget. Wails receives public metadata only, never a token. The bundled host preserves the user’s gh config path across XDG isolation, or its existing app-local gh account when present. |
| CLI (`cmd/chiso`, legacy `cmd/muxterm` alias) | No separate CLI GitHub release discovery command exists. CLI-started hosts use the host path above; shell bootstrap uses the installer below. |
| Installer latest lookup (`install.sh`) | `gh auth token --hostname github.com` checks authentication without capturing the token; `gh api` performs lookup. Missing/rejected authentication falls back to an hourly cached public curl lookup; rate errors do not switch to the anonymous budget. `--version` skips discovery. |
| Pinned installer, host assets, Mac checksum/archive downloads | Public non-API downloads without authorization, including the initial GitHub asset hop and redirects. Existing checksum and Mac signature/team/bundle/version checks still apply. |

The per-user release cache retains public last-known data on credential/network
failure and labels it last-known. Anonymous freshness and failed attempts last
one hour; manual refresh cannot override either. ETags/freshness are credential- and endpoint-
scoped. A changed credential cannot reuse another credential's validator. A file
lock spans revalidation and persistence; fresh automatic reads last 15 minutes,
manual reads coalesce for one minute, and failed reads back off for two minutes.
Rate pauses take precedence over manual refresh. The shared `github-budgets`
cache serializes Inbox/release requests by selected account across local processes
and honors Retry-After/reset and low remaining budgets. Environment-only tokens
use a credential fingerprint because no account login is available locally.
A separate shared anonymous gate records per-endpoint attempts before HTTP and
limits total anonymous requests to 30/hour per local user, leaving headroom in
GitHub’s shared IP quota. Low anonymous budget uses a 10-request reserve.
Neither cache stores tokens. Inbox retains its existing source/account backoff and
quiet transient recovery. gh requests honor the caller’s HTTP timeout; stalled
commands cannot hold the discovery lock indefinitely. Release errors are
returned locally to the caller.

Direct HTTP API redirects must remain on the exact origin (Inbox further pins
HTTPS api.github.com). Authenticated gh requests use gh’s host-scoped credential
transport; controlled redirects must show no authorization on the external hop.
Custom release endpoint overrides never receive a GitHub token. The signed Mac Actions
fixture uses a synthetic credential and loopback-only public metadata; it is not
a production anonymous fallback. Development host status checks still skip API
requests. Installer credentials stay inside gh, never the shell, arguments or asset requests.
Installer anonymous lookup uses a separate private cache and lock; it does not
join the running host’s on-disk cache. Failed attempts also reserve the hour.
Authenticated network/rate errors retain cached data rather than spending a
second anonymous budget; only authentication rejection permits fallback.

## Future public feed recommendation (not deployed)

Use a small versioned JSON manifest plus a stable channel pointer on the project's
existing public static site/CDN. No new service or shared client secret is needed.
[Sparkle’s appcast publishing model](https://sparkle-project.org/documentation/publishing/)
and [electron-updater's generic static provider](https://www.electron.build/docs/features/auto-update/)
separate public metadata from downloads. GitHub API ETags alone do not solve
no-login discovery: GitHub documents free primary-budget 304 revalidation only
for correctly authorized requests in its
[REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api).

A proposed manifest contains schema version, channel, release tag, publication
and expiry times, minimum compatible client, and per-platform immutable asset
URLs, sizes and SHA-256 digests. Keep Mac code-signature/team/bundle/version
verification and host archive checksum checks. Sign manifests with a dedicated
release signing key and pin its public key in clients; checksums fetched beside
an unsigned mutable manifest are not an independent trust root. Define key
rotation, expiry, channel selection and downgrade/replay policy before shipping.

Publish and verify all CLI/Mac/Android assets and checksum manifests first. Only
then atomically publish a versioned feed and advance the stable pointer; a failed
platform job must leave the pointer unchanged. Cache immutable manifests long
term; revalidate a short-lived stable pointer with ETag/Last-Modified and jitter.
On network/rate/integrity failures retain explicitly last-known data and back off;
avoid a GitHub API fallback entirely once feed trust and rollout are established.
Existing clients keep gh-first/hourly public discovery until upgraded; `--version <tag>` remains a public
bootstrap escape hatch. This document proposes the feed; it creates no hosting,
DNS, publisher credentials, or production configuration.
