#!/bin/sh
# Container start for the worker (backend/worker.py): the scheduler's own process. Run exactly ONE: every copy would
# run every scheduled job (production layer step 3, docs/team/uzair.md).
# Local startup migrations use an advisory lock; production can delegate them to the deployer.
# Validation mode checks settings/schema but launches no scheduler or business heartbeat.
set -e
# The settings first (backend/startup_checks.py): a misconfigured deploy stops before the migration changes anything.
python -m backend.scripts.check_config --role worker
exec python -m backend.scripts.start_runtime --role worker
