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

Android builds use a source-pinned private build copy to select Crush's existing
ncruces SQLite backend. Android's app seccomp rejects legacy stat syscalls from
the default modernc musl shim. The build patch changes two constraints only;
Chiso's ledger uses the same portable backend on Android. SQLite is embedded;
there is no Linux filesystem or external database process.
