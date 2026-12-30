# Chiso for macOS

This Wails app bundles the full chiso server and opens it locally in a Mac
window. It starts its own loopback listener when the app launches, with config,
terminal sessions, and durable data in `~/Library/Application Support/chiso-desktop/local`. Existing installs
continue to use their previous data directory during migration.
The native title bar shares chiso's colors, including when the theme changes.
In **Settings → About**, turn on **Run server in background**. The same
switch is available in **Chiso → Connection and ports…**. The service starts on Quit and at login.
It uses the desktop data folder and listens only on this Mac.

**Server port** defaults to **8311** for new services. Existing services keep
their saved port. To change it, enter an available port from 1024 to 65535
and choose **Save port**. Quit Chiso to apply the change. If the CLI already
uses 8311, choose another port. The browser address is
`http://127.0.0.1:<port>/`. The setting survives disabling and re-enabling
the service. The foreground app uses this port when it is available. If another service
already owns it, the app uses a temporary port and shows the actual address.

Reopening the app connects to that server. **Open in browser** opens the
same workspace. Turn the switch off to stop the service on the next Quit.
The app must stay in its installed location. macOS can manage the login item
under **System Settings → General → Login Items**.

The service uses the included server. Homebrew and the separate CLI
installation are unchanged. With the service off, **When quitting** controls
whether terminal sessions continue after the server stops. SSH forwards
always close with the app.

The download contains no Node.js, npm, Python interpreter, or coding agent SDK
packages. Terminal workspaces and the browser work without them. Codex, Claude,
and ACP chats require Node.js 22 and npm installed on the Mac. Install Codex or
Claude Code separately and sign in; New Chat shows setup commands and uses the
installed CLI version. On the first such chat, chiso downloads only the locked
SDK support libraries into its versioned user cache. Finder launches search
Homebrew, mise, asdf, Volta, and common user tool locations for the commands.
Amplifier uses an existing Python environment.

## CI build

The **Mac App** GitHub Actions workflow builds and ad hoc signs an Apple
Silicon `.app` on a Mac runner. Download the `chiso-macos-arm64`
artifact from a successful run, unzip it, and open the app. The artifact is
ad hoc signed for development, not notarized for public distribution.

## Downloadable release

A `v*` tag builds a Developer ID signed, notarized, stapled Apple Silicon DMG
and an updater ZIP, then attaches both to the existing GitHub Release. The
signed app's **Settings → About → Update and restart** button downloads the ZIP,
checks its SHA-256 digest and Apple signature, replaces the installed app, and
reopens it. The app must be writable by the current user; a development or
ad hoc signed build cannot update itself. Existing installs need one manual
upgrade to a release containing this updater before that button appears. This
uses the same Apple ID
app-specific password method as SideHuddle; it does not publish to the Mac App
Store. Configure these repository Actions secrets before tagging:

- `MACOS_DEVELOPER_ID_P12_BASE64`: base64 encoded Developer ID Application `.p12`
- `MACOS_DEVELOPER_ID_P12_PASSWORD`: password used when exporting the `.p12`
- `APPLE_APP_PASSWORD`: Apple ID app-specific password for notarization

Set repository variable `APPLE_NOTARY_APPLE_ID` to the Apple ID that owns the
Developer team. The existing `APPLE_TEAM_ID` variable identifies that team.
To verify credentials before publishing a release, manually run **Mac App**
with `signed_preview` enabled. It uploads the notarized DMG as a workflow
artifact without creating a GitHub Release.

## Build on a Mac

Install Go 1.25 or later, Node 22, npm, and Xcode Command Line Tools. Then:

```sh
cd desktop
./build-mac.sh
open bin/Chiso.app
```

For optional remote chiso or dev server forwarding, set the SSH host to an
alias from `~/.ssh/config` or to `user@host`. Set the remote chiso URL to its
HTTPS address, or to `http://localhost:<port>/` to forward its port over SSH.

Port forwards stop when the app quits.
