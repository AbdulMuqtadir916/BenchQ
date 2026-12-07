"""Read-only readiness check for the running container (Docker's health check, the deployer's `--wait`); no secret
output.

API: the settings, the baked build in production, then the API's own `GET /ready` (backend/health.py: the database
answers at this image's schema or its authorized compatible one, bounded and cached there), then `GET /health`'s
identity (this commit, this mode). One readiness rule for the API: this check reads /ready rather than repeating it.
/ready is public like every probe, and never proxied by the website; it is read here over the container's loopback.

Worker: the settings, the baked build in production, a read-only database round trip, the schema, and the worker's
fresh process state (backend/deployment.py `check_worker_state`, the one heartbeat file, which also feeds the
watchdog in backend/worker_liveness.py).
"""
import argparse
import json
import sys
from urllib.error import HTTPError
from urllib.request import urlopen

from sqlalchemy import text

from backend import startup_checks
from backend.build_info import build_commit
from backend.deployment import check_worker_state, validation_mode
from backend.logging_setup import redact


def check(role: str) -> None:
    startup_checks.require_config(role)
    from backend.config import IS_PRODUCTION
    from backend.db_schema import check_schema_at_head
    from backend.models.db import engine
    if IS_PRODUCTION and build_commit() == "unknown":
        raise RuntimeError("Production readiness requires a baked commit")
    if role == "worker":
        with engine.connect() as connection:
            connection.execute(text("SET TRANSACTION READ ONLY"))
            connection.execute(text("SELECT 1"))
        check_schema_at_head()
        check_worker_state()
    else:
        try:
            with urlopen("http://127.0.0.1:8000/ready", timeout=5):
                pass
        except HTTPError:
            raise RuntimeError("API is not ready") from None   # the API logged why (backend/health.py)
        with urlopen("http://127.0.0.1:8000/health", timeout=5) as response:
            health = json.load(response)
        if (health.get("commit") != build_commit()
                or health.get("mode") != ("validation" if validation_mode() else "serving")
                or health.get("status") != "ok"):
            raise RuntimeError("API identity or mode does not match this deployment")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--role", choices=("api", "worker"), required=True)
    args = parser.parse_args(argv)
    try:
        check(args.role)
    except Exception as refused:
        # A plain RuntimeError is this app's own refusal and names no values; other messages can, so only their type.
        reason = redact(str(refused)) if type(refused) is RuntimeError else type(refused).__name__
        print(f"Readiness check failed: {reason}", file=sys.stderr)
        return 1
    print(f"{args.role} ready")
    return 0


if __name__ == "__main__":
    sys.exit(main())
