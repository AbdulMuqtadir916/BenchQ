"""Deployment controls: validation mode performs checks without starting business work."""
import json
import os
from pathlib import Path
import tempfile
import time

from backend.build_info import build_commit

WORKER_STATE = Path("/tmp/benchq-worker-state.json")


def validation_mode() -> bool:
    value = os.environ.get("BENCHQ_VALIDATION_MODE", "").strip().lower() or "false"
    if value not in ("true", "false"):
        raise RuntimeError("BENCHQ_VALIDATION_MODE must be true or false")
    return value == "true"


def migration_owner() -> str:
    value = os.environ.get("BENCHQ_MIGRATION_OWNER", "").strip().lower() or "startup"
    if value not in ("startup", "deployer"):
        raise RuntimeError("BENCHQ_MIGRATION_OWNER must be startup or deployer")
    return value


def write_worker_state() -> None:
    state = {"pid": os.getpid(), "updated_at": time.time(), "commit": build_commit(),
             "mode": "validation" if validation_mode() else "serving"}
    # Atomic, private, container-local heartbeat. No database writes in validation mode.
    with tempfile.NamedTemporaryFile(mode="w", dir=WORKER_STATE.parent, prefix=".benchq-worker-",
                                     delete=False) as output:
        temporary = Path(output.name)
        try:
            json.dump(state, output)
            output.flush()
            os.replace(temporary, WORKER_STATE)
        finally:
            temporary.unlink(missing_ok=True)


def check_worker_state() -> None:
    state = json.loads(WORKER_STATE.read_text(encoding="utf-8"))
    expected_mode = "validation" if validation_mode() else "serving"
    if (not 0 <= time.time() - state["updated_at"] <= 30 or state["commit"] != build_commit()
            or state["mode"] != expected_mode or not isinstance(state["pid"], int) or state["pid"] <= 0):
        raise RuntimeError("Worker state is stale or does not match this deployment")
    os.kill(state["pid"], 0)


class DeploymentGate:
    """Block even read requests before auth/session lookup; some GET handlers mutate incidental state."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and validation_mode() and (scope["method"], scope["path"]) != ("GET", "/health"):
            from backend.problem import problem_response
            response = problem_response(503, "BenchQ is being updated. Try again shortly.",
                                        headers={"Retry-After": "60"})
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)
