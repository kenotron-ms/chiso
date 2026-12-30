"""Live MCP integration using Unified's pinned native client and actual overlay."""
import asyncio
import json
import os
from pathlib import Path
import sys
import subprocess

assert os.environ.get("COMMON_MCP_LIVE_BROWSER") == "1"
bundle_path, module_path = sys.argv[1:]
sys.path.insert(0, module_path)
from amplifier_module_tool_mcp.client import MCPClient


async def main():
    manifest = json.loads(Path(bundle_path).read_text())
    expected = manifest["tools"][0]["source"].rsplit("@", 1)[1]
    actual = subprocess.check_output(["git", "-C", module_path, "rev-parse", "HEAD"], text=True).strip()
    assert actual == expected, "Use the exact pinned Unified MCP module"
    assert manifest["includes"] == [{"bundle": "owned-base"}]
    servers = manifest["tools"][0]["config"]["servers"]
    assert sorted(servers) == ["broken", "broken_response", "chiso", "http_echo", "local_echo"]
    for name, row in servers.items():
        client = MCPClient(name, row["command"], row["args"], row.get("env"),
                           read_timeout_seconds=8)
        try:
            await client.connect()
            names = [tool["name"] for tool in client.tools]
            if name.startswith("broken"):
                assert names == []
            elif name == "chiso":
                assert "list_workspaces" in names
            else:
                assert "verify_marker" in names
                result = await client.call_tool("verify_marker", {})
                serialized = result.model_dump_json()
                assert "COMMON_MCP_" in serialized
                assert "_OK" in serialized
                assert "ENV_ISOLATION_FAILED" not in serialized
        finally:
            await client.disconnect()
    print(json.dumps({"persistentOverlay": True, "nativeClientCalls": True}))


asyncio.run(main())
