"""Chiso's process boundary to the canonical Resolve library; no service workflow here."""

import asyncio
import base64
import contextlib
import importlib.metadata
import json
import os
import subprocess
import sys


def failure(capability, code, message):
    return {"capability": capability, "outcome": "failed", "data": {},
            "issues": [{"code": code, "message": message}]}


async def main():
    os.umask(0o077)
    envelope = json.load(sys.stdin)
    capability = envelope["capability"]
    try:
        from resolve_smart_tool import Resolve
        from resolve_smart_tool.models import ToolError, Binding
        from resolve_smart_tool.surface import invoke
        from resolve_smart_tool.transport import Transport, credentials
    except ImportError:
        return failure(capability, "client_missing",
                       "Install the Resolve client in Sandboxes.")

    # Keep canonical transport and receipt behavior. A credential callback adds
    # the app's guided-account constraint only at the actual network boundary;
    # reading an accepted/unknown local receipt does not acquire credentials.
    def guarded_credentials(binding):
        expected = envelope.get("expected_account")
        if not expected:
            return credentials(binding)
        if binding.identity != envelope.get("expected_binding") or binding.auth != "az":
            raise ToolError("service_auth_context", "Check the Azure account")

        def check_account():
            try:
                selected = subprocess.run(
                    ["az", "account", "show", "--subscription", binding.subscription,
                     "--output", "json"], capture_output=True, text=True, timeout=15,
                    check=False)
                if selected.returncode != 0:
                    raise ToolError("service_auth", "Sign in to Azure")
                if len(selected.stdout) > 1_048_576:
                    raise ValueError()
                account = json.loads(selected.stdout)
                if (str(account.get("id", "")).casefold() != binding.subscription.casefold()
                        or str(account.get("tenantId", "")).casefold() != binding.tenant.casefold()
                        or str(account.get("user", {}).get("name", "")).casefold() != expected.casefold()):
                    raise ToolError("service_auth_context", "Check the Azure account")
            except (OSError, ValueError, TypeError, AttributeError, subprocess.TimeoutExpired):
                raise ToolError("service_auth", "Sign in to Azure") from None

        check_account()
        value = credentials(binding)
        check_account()
        return value

    def transport_factory(binding):
        return Transport(binding, credential_provider=guarded_credentials)

    def resolve(home=None):
        return Resolve(home, transport_factory=transport_factory)

    try:
        if capability == "readiness":
            # Importability is deliberately distinct from service/model readiness.
            return {"capability": capability, "outcome": "completed", "data": {
                "client_version": importlib.metadata.version("amplifier-smart-tool-resolve"),
                "service_checked": False, "local_model_required": False}, "issues": []}
        if capability == "connections":
            # Canonical store owns aliases and binding validation. Export only
            # identity metadata; credentials never cross the browser boundary.
            with resolve(envelope.get("bindings_directory")) as client:
                with client.store.connect() as db:
                    names = [row["name"] for row in db.execute("SELECT name FROM config ORDER BY name")]
                connections = []
                for name in names:
                    binding = client.binding(name)
                    connections.append({"service": name, "identity": binding.identity,
                        "endpoint": binding.endpoint, "auth": binding.auth, "audience": binding.audience,
                        "tenant": binding.tenant, "subscription": binding.subscription,
                        "account": binding.credential_context})
            return {"capability": capability, "outcome": "completed",
                    "data": {"connections": connections}, "issues": []}
        if capability == "configure-connection":
            binding = Binding.model_validate(envelope["request"]["binding"])
            # Account/endpoint edits create another alias; old Work is immutable.
            name = "sandbox-" + binding.identity[:24]
            with resolve(envelope["state_directory"]) as client:
                client.configure(name, binding)
            return {"capability": capability, "outcome": "completed", "data": {
                "service": name, "identity": binding.identity}, "issues": []}
        if capability == "retain-binding":
            with resolve(envelope.get("bindings_directory")) as source:
                binding = source.binding(envelope["service"])
                if binding.identity != envelope["request"]["identity"]:
                    raise ToolError("binding_changed", "Refresh the connection")
                with resolve(envelope["state_directory"]) as destination:
                    destination.configure(envelope["service"], binding)
            return {"capability": capability, "outcome": "completed", "data": {}, "issues": []}
        if capability == "projects":
            # Catalog reads use the selected current configured binding/account,
            # never a retained Work binding from a previous connection.
            with resolve(envelope.get("bindings_directory")) as client:
                binding = client.binding(envelope["request"]["service"])
                return client.projects(binding, member_only=True).model_dump(mode="json")
        with resolve(envelope["state_directory"]) as client:
            service = envelope.get("service")
            if service:
                try:
                    client.binding(service)
                except ToolError as exc:
                    if exc.code != "service_missing":
                        raise
                    # Import only the selected public binding metadata, never credentials.
                    # A private binding, once retained, is never overwritten on recovery.
                    with resolve(envelope.get("bindings_directory")) as configured:
                        client.configure(service, configured.binding(service))
            if capability == "monitor":
                # Internal deterministic composition of canonical reads. No
                # service routes, models, answers or remote effects live here.
                request = envelope["request"]
                observed = await invoke(client, "wait", {
                    "ref": request["ref"], "timeout_seconds": 45,
                    "interval_seconds": 15})
                result = observed.model_dump(mode="json")
                result["capability"] = "monitor"
                cursor = request.get("cursor", "")
                try:
                    events = await invoke(client, "evidence-read", {
                        "ref": request["ref"], "source": "events", "cursor": cursor,
                        "max_pages": 1, "limit": 8000,
                        "transfer_max_bytes": 2097152, "timeout_seconds": 30})
                except ToolError as exc:
                    result["outcome"] = "partial"
                    result["issues"].append({"code": exc.code, "message": str(exc)})
                    return result
                result["issues"] += events.model_dump(mode="json")["issues"]
                capture = events.data.get("capture_snapshot")
                if capture:
                    # This exact capture was just authorized and returned by
                    # evidence-read. Read all its retained bytes locally; the
                    # diagnostic character window must not skip cursor events.
                    retained = client.store.read_snapshot(capture)
                    pages = json.loads(base64.b64decode(retained["body_base64"]))
                    watermarks = dict(request.get("watermarks") or {})
                    new_events = 0
                    last_event = None
                    for page in pages["pages"]:
                        for event in page["response"]["events"]:
                            attempt, producer, sequence = (event.get(k) for k in
                                ("attempt_id", "producer_id", "sequence"))
                            if (not isinstance(attempt, str) or not isinstance(producer, str)
                                    or type(sequence) is not int or sequence < 0):
                                result["outcome"] = "partial"
                                result["issues"].append({"code": "event_identity_unavailable",
                                    "message": "Retain the event cursor until stream identity is available."})
                                return result
                            stream = json.dumps([attempt, producer], separators=(",", ":"))
                            if sequence > watermarks.get(stream, -1):
                                watermarks[stream] = sequence
                                new_events += 1
                                last_event = {"attempt_id": attempt, "producer_id": producer,
                                    "sequence": sequence, "record_kind": event.get("record_kind")}
                    result["data"]["monitor_events"] = {
                        "request_cursor": cursor,
                        "next_cursor": pages["next_cursor"],
                        "has_more": pages["has_more"],
                        "capture_snapshot": capture,
                        "capture_sha256": retained["retained_sha256"],
                        "watermarks": watermarks, "new_events": new_events,
                        "last_event": last_event,
                        "event_count": sum(len(p["response"]["events"]) for p in pages["pages"]),
                        "page_hashes": [p["raw_sha256"] for p in pages["pages"]]}
                elif result["outcome"] == "completed":
                    result["outcome"] = "partial"
                return result
            result = await invoke(client, capability, envelope["request"])
            return result.model_dump(mode="json")
    except ToolError as exc:
        return failure(capability, exc.code, str(exc))
    except (ValueError, TypeError, KeyError, OSError):
        # Validation errors can contain supplied secrets. Never return their repr.
        return failure(capability, "invalid_request_or_local_io",
                       "Check the canonical capability request and private state directory; no automatic retry was performed.")


if __name__ == "__main__":
    try:
        # Keep third-party progress/logging out of the structured protocol.
        with contextlib.redirect_stdout(sys.stderr):
            result = asyncio.run(main())
    except Exception:
        result = failure("unknown", "bridge_interrupted",
                         "The local bridge did not finish. Inspect the retained operation receipt before any retry.")
    print(json.dumps(result, ensure_ascii=False))
    sys.exit({"completed": 0, "needs_input": 2, "partial": 3,
              "failed": 1, "cancelled": 130, "unknown": 4}[result["outcome"]])
