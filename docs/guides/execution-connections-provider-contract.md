# Sandbox connection provider handoff

Settings → Sandboxes lists execution connections independently of AI harnesses.
Resolve supports guided endpoint/account setup and import of existing aliases.
Docker execution remains a separate provider.

## Public API

All routes use the existing authenticated same-origin API protection and return
`Cache-Control: no-store`. No credentials or canonical binding objects are public.

| Route | Contract |
| --- | --- |
| `GET /api/execution-connections` | `{scope, providers, connections}`; saved choices only |
| `POST /api/execution-connections/import?provider=resolve` | Explicitly add/re-add canonical aliases; preserve existing Work |
| `PATCH /api/execution-connections/{id}` | `{expectedRevision, name?, disconnected?}` |
| `POST /api/execution-connections/{id}/check` | `{expectedRevision}`; authenticated provider read |

Mutations return the updated row, except import returns the list. Stale revisions
return 409; unknown or foreign-scope identities return 404. Failed authentication
is recorded as `unavailable`, never inferred from client importability. `connected`
means the last member-project read succeeded, at `checkedAt`; it does not certify
that a hosted Goal can execute. Re-adding a forgotten connection resets the observation to `unchecked`.

Shared browser types are in `web/src/lib/execution-connections.ts`. A provider
advertises its ID/name, supported setup actions and supported lifecycle capabilities.
The Settings component renders provider metadata and existing import entry points.
Provider-specific forms can extend this destination without changing AI selection.

## Identity, storage and adapter boundary

`executionConnectionAdapter` supplies `Descriptor`, `Import` and `Check`. Register
an adapter in `executionConnectionAdapters`. Capabilities describe supported
operations; they do not introduce another scheduler, goal loop, or automatic retry.
The existing Work execution contract continues to own lifecycle/effect authorization.
A Docker adapter must advertise its own subset and retain native process/container
identity; it must not imitate hosted Resolve receipts.

The ID hashes the account scope, provider, canonical binding identity and alias.
Account scope includes hostname, OS UID and private Chiso state root. Metadata is
stored atomically in `execution-connections.json` (0600). Imported canonical
bindings are retained in private `execution-connections/{id}` storage using the
canonical client. The binding references its credential context; credentials stay
in canonical credential stores. Name edits cannot replace an endpoint or account.
A changed canonical alias imports as another identity; an ambiguous alias requires
explicit selection. Existing aliases are never reconfigured by this foundation.

**Forget** removes the saved choice from the list and future selection. It does
not sign out, delete provider credentials, cancel remote work or alter existing
Work. Private binding metadata remains for Work that already selected it.
The legacy API field `disconnected: true` implements Forget for compatibility;
it does not describe a network disconnect. Listing never restores a forgotten
choice. Explicit import through Add connection can re-add it with the same ID,
retaining the saved name and resetting readiness to `unchecked`.

## Project and Work integration

`sdkWorkExecution` adds optional `connectionId`; existing `target`, `service`,
`projectId`, `allowed` and harness semantics remain. Native remains independent.
New filing (including graph filing) enriches an unambiguous imported alias with its
connection ID. Existing drafted/queued/running records are never backfilled.
Explicit item selections and project settings validate current scope and connection
availability, including legacy alias-only project updates. Existing Work continues using its immutable retained binding after
Forget. Resolve invocations validate the current host/account scope before using the retained
binding directory; a copied foreign connection cannot fall back to another account. Existing
operations still reconcile their original receipts rather than replaying.

Provider setup should save the chosen connection ID into the project preference
and linked Resolve selection. Reuse the existing project version and Work revision
controls. Item editing must continue loading the item's own project, independent
of the visible Work list. Keep effects and source authorization unchanged.

## Delivery gates

This document defines the reusable boundary; it is not verification evidence.
The Work record and PR carry actual browser/sessiond, authenticated readiness,
persistence/restart, isolation, snapshot, Forget, desktop/phone and static-check
results. Provider nodes own guided setup/real execution qualification. Integration
owns final merge/release and resource cleanup. Product explanations remain short
phrases. No automated/external PR review should be requested without an explicit
human request for that review.

## Guided Resolve setup

`GET /api/resolve-setup` reports API-client importability, installer availability
and Azure CLI account metadata. Tokens are never part of this response.
`POST /api/resolve-setup/client` takes a caller-generated `callId` and retains an
installation operation; `GET /api/resolve-setup/client/{callId}` observes it.
The client is pinned to a canonical source revision and installed without the
Agent extra. Its interpreter and environment live together in the app cache.
Legacy Python overrides remain operator managed. When Chiso isolates its own
config, installation uses file copies rather than filesystem cloning and
references the existing GitHub CLI account store for the
pinned client's source access; tokens are not copied and XDG isolation stays intact.
Unavailable source access remains an installation failure, never permission to
use another repository or a model-backed substitute.

`POST /api/resolve-setup/signin` accepts `callId`, tenant and audience. Azure CLI
owns the actual device-code flow and token store. The matching GET route exposes
only the public challenge/state. For a selected connection it first checks the
exact retained binding; valid access returns `reused`, independently of login
completion. Guided bindings check the intended Azure account at canonical
transport credential acquisition, including Settings, Work and project catalogs.
Local receipt reads stay available without current authentication. Imported
opaque credential contexts retain canonical semantics. Older saved rows hydrate
display/auth metadata only from the exact retained binding; identity and readiness
remain unchanged. DELETE on the same sign-in route cancels only its login process group,
including CLI wrapper children. Graceful app shutdown also cancels that group.
Rejected sign-in admission is reconciled against the same ID. Unknown outcomes
retain the original request and ID for Check/Retry, even after form edits.
Reloads observe the original ID. Restarted
observers report interrupted sign-in rather than replaying it. Human sign-in
and consent remain required; sign-in never submits hosted Work.

`POST /api/execution-connections/resolve` creates an immutable canonical binding
from an HTTPS origin, explicit Azure account selection and audience. First-party
production/staging Resolve use `api://amplifier-resolve`; other services require
an explicit operator-provided audience. `replaceId` and `expectedRevision` edit
a saved choice by creating another binding and forgetting the old choice when
identity changes. Existing Work and project snapshots retain their identities.
Name-only edits use the original PATCH.

`GET /api/execution-connections/{id}/projects` returns the actual member-only
inventory and connection revision. `POST /api/execution-connections/{id}/project`
requires connection/project revisions and explicit Chiso/Resolve project IDs. It
rechecks membership and saves defaults for future Work, retaining any existing
project effect policy. A first link permits submit/upload; publication and merge
are never granted by setup. Item-level overrides are unchanged. Check records
authenticated catalog access, separately from client availability or hosted
execution/return verification.

Before freezing a deterministic submit, Chiso validates each upload reference
against this Work’s completed canonical upload operation, prepared file handle
and binding. Map file fields to the upload result’s `operation_id`, never its
`attempt_id`. Invalid arguments create no invocation or submission reservation.
Existing frozen submissions and uncertain receipts remain unchanged.
