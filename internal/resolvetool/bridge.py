"""Chiso's process boundary to the canonical Resolve library; no service workflow here."""

import asyncio
import contextlib
import importlib.metadata
import json
import os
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
    except ImportError:
        return failure(capability, "client_missing",
                       "Install the Resolve client in Sandboxes.")

    try:
        if capability == "readiness":
            # Importability is deliberately distinct from service/model readiness.
            return {"capability": capability, "outcome": "completed", "data": {
                "client_version": importlib.metadata.version("amplifier-smart-tool-resolve"),
                "service_checked": False, "local_model_required": False}, "issues": []}
        if capability == "connections":
            # Canonical store owns aliases and binding validation. Export only
            # identity metadata; credentials never cross the browser boundary.
            with Resolve(envelope.get("bindings_directory")) as client:
                with client.store.connect() as db:
                    names = [row["name"] for row in db.execute("SELECT name FROM config ORDER BY name")]
                connections = []
                for name in names:
                    binding = client.binding(name)
                    connections.append({"service": name, "identity": binding.identity,
                        "endpoint": binding.endpoint, "audience": binding.audience,
                        "tenant": binding.tenant, "subscription": binding.subscription,
                        "account": binding.credential_context})
            return {"capability": capability, "outcome": "completed",
                    "data": {"connections": connections}, "issues": []}
        if capability == "configure-connection":
            binding = Binding.model_validate(envelope["request"]["binding"])
            # Account/endpoint edits create another alias; old Work is immutable.
            name = "sandbox-" + binding.identity[:24]
            with Resolve(envelope["state_directory"]) as client:
                client.configure(name, binding)
            return {"capability": capability, "outcome": "completed", "data": {
                "service": name, "identity": binding.identity}, "issues": []}
        if capability == "retain-binding":
            with Resolve(envelope.get("bindings_directory")) as source:
                binding = source.binding(envelope["service"])
                if binding.identity != envelope["request"]["identity"]:
                    raise ToolError("binding_changed", "Refresh the connection")
                with Resolve(envelope["state_directory"]) as destination:
                    destination.configure(envelope["service"], binding)
            return {"capability": capability, "outcome": "completed", "data": {}, "issues": []}
        if capability == "projects":
            # Catalog reads use the selected current configured binding/account,
            # never a retained Work binding from a previous connection.
            with Resolve(envelope.get("bindings_directory")) as client:
                binding = client.binding(envelope["request"]["service"])
                return client.projects(binding, member_only=True).model_dump(mode="json")
        with Resolve(envelope["state_directory"]) as client:
            service = envelope.get("service")
            if service:
                try:
                    client.binding(service)
                except ToolError as exc:
                    if exc.code != "service_missing":
                        raise
                    # Import only the selected public binding metadata, never credentials.
                    # A private binding, once retained, is never overwritten on recovery.
                    with Resolve(envelope.get("bindings_directory")) as configured:
                        client.configure(service, configured.binding(service))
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
