"""Select migration ownership, then exec the normal single-process API or worker."""
import argparse
import logging
import os
import sys

from backend import startup_checks
from backend.deployment import migration_owner, validation_mode
from backend.logging_setup import configure_logging

logger = logging.getLogger(__name__)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--role", choices=("api", "worker"), required=True)
    role = parser.parse_args(argv).role
    try:
        startup_checks.require_config(role)
        owner = migration_owner()
        validating = validation_mode()
        if owner == "startup" and os.environ.get("BENCHQ_SCHEMA_COMPATIBILITY_FILE"):
            raise RuntimeError("A compatibility record requires deployer-owned migrations")
    except RuntimeError as refused:
        print(str(refused), file=sys.stderr)  # validation errors name settings, never their values
        return 1
    if owner == "startup" and not validating:
        from backend.scripts import db_upgrade
        try:
            db_upgrade.main()
        except Exception:
            # The log formatter keeps the message and traceback (which say how to fix it) and masks database values.
            configure_logging()
            logger.exception("Startup migration failed; the application was not started")
            return 1
    command = ([sys.executable, "-m", "uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000",
                "--workers", "1", "--no-access-log", "--no-server-header"] if role == "api"
               else [sys.executable, "-m", "backend.worker"])
    os.execv(sys.executable, command)
    return 0


if __name__ == "__main__":
    sys.exit(main())
