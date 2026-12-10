# Watch an Azure Container Apps Job without an agent loop

Use an existing authenticated Azure CLI on the selected Chiso machine. Supply the
actual subscription ID, resource group, job and (for a pinned watch) execution
name. Nothing here creates, starts, stops or deploys a resource, and no command
changes the global Azure subscription. Never create a monitor from placeholder
identifiers. In Jobs, choose **Command watch** or ask the assistant to create the
structured watch through `create_command_watch`.

## Confirm the read-only output contract

Azure documents [`az containerapp job execution list/show`](https://learn.microsoft.com/en-us/cli/azure/containerapp/job/execution)
and the [execution schema](https://learn.microsoft.com/en-us/rest/api/resource-manager/containerapps/jobs-executions/list?view=rest-resource-manager-containerapps-2025-07-01).
The CLI list result is an array of executions; REST wraps that collection in
`value`. An execution has `name` and `properties.status`, `properties.startTime`
and optional `properties.endTime`. Status values include `Running`, `Processing`,
`Succeeded`, `Failed`, `Stopped`, `Degraded`, and `Unknown`. Success means exactly
`Succeeded`; `Unknown` is never completion. Confirm the installed CLI output on
the supplied resource before enabling a watch; do not assume provider list order.

Run as an explicit executable `az`, with each item below a separate argument.
The commands use the CLI's existing login and pass `--subscription` on every call.
`az account show` can identify the current CLI principal's identity type/tenant;
do not copy tokens or full credential records into Jobs history.

## One pinned execution

Use this argument vector (replace each capitalized placeholder):

```json
["containerapp","job","execution","show","--subscription","SUBSCRIPTION_ID","--resource-group","RESOURCE_GROUP","--name","JOB_NAME","--job-execution-name","EXECUTION_NAME","--output","json","--only-show-errors"]
```

Define the watch as:

```json
{
  "version": 1,
  "observer": {"executable":"az","args":["containerapp","job","execution","show","--subscription","SUBSCRIPTION_ID","--resource-group","RESOURCE_GROUP","--name","JOB_NAME","--job-execution-name","EXECUTION_NAME","--output","json","--only-show-errors"],"timeoutSeconds":30,"maxOutputBytes":65536},
  "projection": {"format":"json","paths":["/name","/properties/status"],"identityPath":"/name"},
  "mode":"match",
  "predicate":{"op":"in","path":"/properties/status","values":["Succeeded","Failed","Stopped"]},
  "continuous":false,
  "intervalSeconds":60
}
```

This reports terminal status, including failure/stop. For success only use
`{"op":"equals","path":"/properties/status","value":"Succeeded"}`.
Because the command pins an execution, a previous run cannot satisfy it. An
already-complete pinned execution alerts at its first successful check.

Example request: “Watch execution EXECUTION_NAME of ACA Job JOB_NAME in resource
group RESOURCE_GROUP, subscription SUBSCRIPTION_ID on this machine. Tell this
chat once it succeeds, fails or stops. Use the existing Azure CLI login; read only.”

## Latest execution and subsequent executions

Use `list`, then select the latest execution by start time, with name as a stable
tie-breaker. This avoids depending on provider ordering. JMESPath is passed as
one literal argument to Azure CLI; it is not a shell expression:

```json
["containerapp","job","execution","list","--subscription","SUBSCRIPTION_ID","--resource-group","RESOURCE_GROUP","--name","JOB_NAME","--query","sort_by(sort_by(@, &name), &properties.startTime)[-1]","--output","json","--only-show-errors"]
```

Use the same projection/predicate as the pinned recipe, set `continuous:true`
and `ignoreInitialMatch:true`. The initial already-terminal latest execution
establishes a quiet baseline. A new latest execution has its own `/name`, so it
can alert even if the previous execution had the same terminal status. Repeated
samples of one still-matching identity stay quiet. A latest execution that is
initially running alerts when it later becomes terminal.

To observe *status changes and newly seen execution identities* instead, use
`mode:change`, omit the predicate and keep both `/name` and `/properties/status`
in the projection. Ignore unrelated timestamps by leaving them out of `paths`.
The first good sample is always quiet in change mode.

This is a sampled **latest execution** watch, not a complete execution audit:
older executions can finish after a newer run starts, and very short executions
can be missed between polls. Pin a specific execution to guarantee that a prior
successful run cannot stand in for the requested one. Starting a watch before
any execution exists yields JSON null and an unknown observation; the first
later valid sample establishes the baseline. To watch that first execution's
completion too, leave `ignoreInitialMatch:false`.

Example request: “Watch changes to the latest execution name and status for ACA
Job JOB_NAME, RESOURCE_GROUP, SUBSCRIPTION_ID. Keep watching and alert only on
projected changes. Don't start or stop any Azure resource.”

## Missing data, access and verification limits

An empty execution list projects to `null`: unknown/no execution, no alert, no
baseline replacement. Access denied, expired login, throttling, network failure,
nonzero exit, malformed/oversized JSON and timeout are unknown, with bounded
backoff and no alert. Run the exact read-only command locally to resolve access;
Chiso retains only a sanitized error category. CLI-level Retry-After is not
available through exit codes; command failures use the bounded error backoff.
The PR observer continues honoring HTTP Retry-After through its existing adapter.

For Work #230, official CLI/REST schema and the installed Azure CLI 2.88.0 were
available. `az account show` confirmed an existing user login, but the request
supplied **no ACA subscription/resource group/job/execution target**. Consequently
no live execution list/show result is claimed. Controlled subprocess fixtures
prove generic watch behavior; they do not prove any real Azure execution. A live
check requires the user to supply an authorized existing target and permission
to read that target. No cloud resource was invented or mutated.
