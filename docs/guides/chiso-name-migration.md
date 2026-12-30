# Chiso installation names and migration

New installations use the Chiso name for the Mac application, Homebrew
formula, Android packages, commands, browser bridge and private runtime roots.

| Surface | Current name |
| --- | --- |
| Mac download | `Chiso-<version>-macos-arm64.dmg` or ZIP |
| Mac application and launcher | `Chiso.app`, `chiso` |
| Mac server | `chiso-server` |
| New Mac login item | `io.ampbox.chiso.desktop.server` |
| New Mac data | `~/Library/Application Support/chiso-desktop/` |
| Homebrew | `brew install kenotron-ms/tap/chiso` |
| CLI | `chiso` |
| Android with Linux runtime | `io.ampbox.chiso` |
| Android with native runtime | `io.ampbox.chiso.native` |
| New CLI runtime | `$XDG_RUNTIME_DIR/chiso/` or `$TMPDIR/chiso-<uid>/` |

The default Mac background server port remains 8311. Existing configured
ports are retained. The foreground app prefers the same port when it is free
and displays its actual address when a separate service already owns it.

## Existing installations

Existing Mac and CLI data is discovered in place. The app never creates a
second empty account to make the directory name look new. An existing
login item retains its ownership and configured port. New login items use
the canonical label.

The existing Homebrew formula continues to receive compatible upgrades.
The canonical formula installs the `chiso` command. Users moving between
formulae must let Homebrew unlink the previous formula first; both
installations use the same Chiso data discovery. Reinstall the CLI service
through `chiso install` if changing its executable path.

Android's new package IDs identify separate applications. The release
includes transfer APKs under the previous IDs. Install the matching transfer
APK over the old app, save a password-encrypted transfer file, then import
it in the new Chiso app. See [Android migration](../../android/README.md#move-from-an-older-installation).
Keep the old app until you verify the imported data. The original local
data is retained by export. Platform permissions, browser account logins
and Termux pairing need to be set up in the new app.

Browser layout and account-scoped settings are copied into their canonical
Chiso keys without deleting the former values while older tabs might still
use them.

## Upgrade recognition

A limited set of old identifiers remains at migration boundaries. Removing
these values would stop already installed applications or stored state from
being recognized.

- The Mac signing bundle identifier stays `io.ampbox.muxterm.desktop`
  so installed native updaters accept the new signed application.
- A compatibility Mac ZIP with the previous name and app directory is
  published for those updaters. New downloads use the Chiso files.
- The previous Homebrew formula, CLI command and archive names remain
  available to installed update callers. They are not the recommended
  installation names.
- Previous service labels, desktop folders, runtime sockets, cookies,
  environment variables, hook entry points and saved protocol values are
  accepted only to find and continue existing installations.
- Android's former package IDs appear in the transfer build configuration,
  launcher aliases and transfer metadata admission list.
- Historical verification captures and Git history preserve the identities
  actually observed at the time.

The optional `chiso migrate-state` command moves offline CLI state to its
canonical physical directories. It refuses concurrent writers and
independent conflicting roots. Ordinary upgrades can discover existing
state without performing this optional move.
