"""The worker's health check (production layer step 5, docs/team/uzair.md): `python -m backend.scripts.worker_alive
--max-age 120`.

Exit 0 and print `fresh` when the worker's event loop wrote its heartbeat file (the one state file,
backend/worker_liveness.py) within `--max-age` seconds; exit 1 and print `stale` or `missing` otherwise. Opens no
database and loads no app: it imports only the standard library and backend/worker_liveness.py, so it is quick and
works while the database is down. Docker's health check is the fuller `python -m backend.scripts.check_ready --role
worker` (the deployment's identity, the database and the schema too); this one answers "is the loop turning?" alone.
"""
import argparse
import sys

from backend import worker_liveness


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Is the worker's event loop ticking?")
    parser.add_argument("--max-age", type=float, default=120, help="seconds the file may be old (default 120)")
    parser.add_argument("--file", default=None, help=f"the file (default {worker_liveness.DEFAULT_FILE})")
    args = parser.parse_args(argv)
    result = worker_liveness.state(args.max_age, args.file)
    sys.stdout.write(result + "\n")
    return 0 if result == "fresh" else 1


if __name__ == "__main__":
    sys.exit(main())
