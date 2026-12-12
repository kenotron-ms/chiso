"""Run the real transport observation in a disposable GitHub runner's DTU."""
import json
import os
from pathlib import Path
import sys
import uuid

from digital_twin_universe.lib import BackendConfig, DigitalTwinUniverseError, destroy, execute, launch, launch_id

if os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("Run through the Release packaging workflow on a disposable runner.")

evidence = Path(os.environ["CHISO_UNIFIED_EVIDENCE"])
evidence.mkdir(parents=True, exist_ok=True)
config = BackendConfig(state_root=Path(os.environ["RUNNER_TEMP"]) / "unified-dtu-control")
operation = uuid.uuid5(uuid.NAMESPACE_URL, "chiso-unified:" + os.environ["GITHUB_RUN_ID"] + ":" + os.environ["GITHUB_RUN_ATTEMPT"]).hex
identity = None

def redact(value):
    secret = os.environ.get("ANTHROPIC_API_KEY", "")
    return value.replace(secret, "[REDACTED]") if secret else value

try:
    if "--cleanup" not in sys.argv:
        universe = launch(".agents/digital-twin-universe/chiso-unified", timeout_seconds=1800, operation_id=operation, config=config)
        identity = universe.id
        (evidence / "dtu.json").write_text(json.dumps({"id": identity, "owner": "Chiso Unified verification", "state": universe.state}, indent=2))
        result = execute(identity, "bash web/scripts/verify-unified-dtu.sh", workdir="/workspace", timeout_seconds=2700, config=config)
        (evidence / "execution.log").write_text(redact(result.stdout + "\n" + result.stderr))
        print(redact(result.stdout + "\n" + result.stderr))
        if result.exit_code:
            raise SystemExit(result.exit_code)
finally:
    # Launch records its operation before starting Docker. Reconcile that
    # receipt even if startup failed or the acknowledgement was interrupted.
    identity = identity or launch_id(operation, config=config)
    if identity:
        try:
            result = destroy(identity, config=config)
            (evidence / "cleanup.json").write_text(result.model_dump_json(indent=2))
            if not result.complete:
                raise SystemExit("DTU cleanup is incomplete; inspect cleanup.json")
        except DigitalTwinUniverseError as error:
            if error.code != "universe-not-found":
                raise
            (evidence / "cleanup.json").write_text(json.dumps({"id": identity, "state": "not-created"}))
