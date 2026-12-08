# Work Inbox

Open a project's **Work** tool and choose **Inbox**. Add a GitHub source using
`owner/repo`, optional comma-separated labels, and an optional assignee. `none`
selects unassigned issues; `*` selects assigned issues. Choose an account from
GitHub Connections or leave it blank to use its active account.

Sources and their filters belong to that project on that Chiso server. They
survive navigation, browser reload and server restart. **Edit** changes the saved
filters. Open the source’s **Source actions** menu for **Edit** and **Remove**.
**Remove** disconnects retrieval and retains imported Work and its source
snapshot. Authentication failures retain the source and show reconnect feedback.

**Start work** admits one canonical local Work for the GitHub issue on this Chiso server. Overlapping sources in different
projects link the same Work and retain its existing project assignment.
The issue leaves **Incoming** and appears in **Processed** with its Work link.
Repeated or simultaneous starts resolve that same Work, including after restart.
A failed or canceled worker remains linked for recovery in Work; importing again
does not reset its status or overwrite edits to its title, brief or labels.

An optional acknowledgment label, such as `muxterm:claimed`, signals handoff on
GitHub. Local admission succeeds independently of label permission. A failed
acknowledgment stays visible beside the Work link and can be retried after the
backoff. Labeling is not an exclusive reservation between Chiso servers.

Reopening an issue on GitHub retains its processed disposition. **Return to
Inbox** explicitly exposes an open matching issue again. Its existing Work and
GitHub labels remain intact. **Use linked Work** processes it again without
creating another Work or resuming a canceled/held execution.

Retrieval runs on the server without a browser owner. Sources normally refresh
every two minutes; a shared serial queue selects at most one due source every
15 seconds and spaces account retrievals by at least one minute. **Refresh**
respects that schedule and all rate gates. Select the source’s sync status to see
request counts, unchanged responses, the next retrieval time and rate-budget guidance. Authenticated ETags cache each page,
including its body. Rate budgets, Retry-After, poll intervals and exponential
backoff postpone retrieval while retaining previous items. Sources exceeding
1,000 matching issues need narrower filters; incomplete retrieval never replaces
the previous successful result.

The first provider is GitHub. Saved sources carry a provider identity so future
providers can add retrieval and admission adapters without changing Work's
execution lifecycle.

Typed `work-inbox-notification` document events connect Inbox producers to the
shared notification host. Arrival/error records use stable IDs stored with the
catalog. Short reads of `/api/work-inbox/events?after=<id>` catch up after
reconnect without holding another browser streaming connection or retrieving
anything from GitHub. The event ledger retains 200 records. The types and browser
bridge live in `web/src/lib/work-inbox.ts`.
