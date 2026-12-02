#!/bin/sh
# A liveness file from before a restart (the container keeps /tmp) must not read "fresh" while the checks and the
# migration below run: deleted first (backend/worker.py deletes it again at its start; backend/worker_liveness.py).
rm -f "${WORKER_ALIVE_FILE:-/tmp/benchq-worker-alive}"
# Container start for the worker (backend/worker.py): the scheduler's own process. Run exactly ONE: every copy would
# run every scheduled job (production layer step 3, docs/team/uzair.md).
# The migration runs under an advisory lock and is a no-op at the newest revision, so the worker and the API may both
# start it: whichever comes second waits, then finds nothing to do, and the worker never starts on an old schema.
set -e
# The settings first (backend/startup_checks.py): a misconfigured deploy stops before the migration changes anything.
python -m backend.scripts.check_config --role worker
python -m backend.scripts.db_upgrade
exec python -m backend.worker
