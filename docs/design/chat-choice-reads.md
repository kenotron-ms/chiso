# Chat choices read contract

Settings and catalog GETs share concurrent discovery. Settings expire after 10 seconds; catalogs after 30 seconds. Unified settings share in-flight work only, preserving live configuration revisions. Discovery keys include the host-owned chat identity and selection or catalog inputs. PATCH and runtime controls invalidate confirmed and failed reads. Failures remain failures; canceled work is not cached.

Each harness and read operation admits one discovery at a time. Loads have a 40-second budget; unavailable and timed-out operations back off for five seconds. ACP initialization stops its owned process after 30 seconds. The remote proxy allows 50 seconds for read headers so backend diagnostics arrive first. Reads do not refresh an existing shared runtime; resident settings do not resume a native chat.

Application and proxy failures expose `X-Chiso-Error-Origin`, `X-Chiso-Error-Code` and `X-Chiso-Read-ID`. Correlated diagnostics record operation, machine, duration and native error type/fingerprint without native error contents. Missing headers on an older or external 502 leave its origin unknown.

The browser shares in-flight URLs, retries a transient read once, and cancels each consumer independently. Settings selections remain explicit mutations. Read feedback stays beside its control, and missing-chat signals cancel and discard related results.
