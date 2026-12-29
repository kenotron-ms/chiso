# Embedded Crush

The facade calls the pinned upstream native backend in the host process.
It also exposes the upstream ACP server to embedders.
It does not launch a helper executable or listen on a network socket. Its
module path shares upstream's namespace to satisfy Go's internal-package
import boundary; this code is maintained by Chiso, not published by Charm.

Crush is licensed FSL-1.1-MIT, not Apache-2.0 or currently unrestricted MIT.
Its license and copyright notices must accompany distributed builds. See the
pinned upstream `LICENSE.md`. Fantasy alone is a different integration and
does not supply Crush's complete harness.

Upstream imports are confined to this module so API changes do not spread
through Chiso. Upgrade only after native ACP session and Android verification.

Run `python3 native/crush/source.py` from the checkout before a Go-only build.
The web production build and Make targets prepare it automatically. The source
directory is generated from the pinned module; only its unchanged module
metadata is tracked. The preparation step never edits shared module-cache
files. Chiso's native queue extension preserves input receipts, active
generation fences and native cancellation while allowing corrections into
the running turn. Review its additions and patch anchors when the upstream
pin changes.

Android builds use a source-pinned private build copy to select Crush's existing
ncruces SQLite backend. Android's app seccomp rejects legacy stat syscalls from
the default modernc musl shim. The Android copy adds two SQLite build constraints;
Chiso's ledger uses the same portable backend on Android. SQLite is embedded;
there is no Linux filesystem or external database process.
