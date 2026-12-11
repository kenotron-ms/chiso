# Live application transport

The offline shell and saved API views introduced by bdf8a8d2 (PR #811) and the asynchronous identity bootstrap introduced by d81d126c have been removed. Chiso loads its authenticated document and live API state from the server. It no longer supports offline cold launch or persists cached Work, transcript, catalog or inventory views.

The legacy service-worker URL now serves a small migration worker with no fetch interception. Activation replaces the prior controller and removes only the shell caches for its own mount. The manifest, icons and online PWA installation remain.

Ordinary editable drafts, completed attachment references and exact input/creation acceptance metadata remain scoped to the authenticated machine/account/state root, browser origin, mount and target host/chat. The authenticated HTML supplies the namespace without a startup request. Legacy authored data is imported once for that exact account; snapshots are ignored and acceptance metadata never executes actions. Storage failure cannot prevent editing or live input.

Native idempotency and settings/access checks remain authoritative. A lost acknowledgement is inspected by exact input ID in the native event journal, independently of transcript pagination. Neither uncertainty nor browser connectivity hints disable subsequent Send or steering. Accepted actions are never automatically replayed.
