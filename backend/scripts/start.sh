#!/bin/sh
# Container start for the API. Local startup migrates; the production deployer can own migrations explicitly.
# The scheduler is not in this process: it runs in the worker (start_worker.sh, production layer step 3).
set -e
# The settings first (backend/startup_checks.py): a misconfigured deploy stops before the migration changes anything.
python -m backend.scripts.check_config --role api
# No uvicorn access log: it prints raw paths, and invite links carry their token there. backend/request_log.py writes
# one line per request with the route pattern instead. No `server` header: it names the server and its version.
exec python -m backend.scripts.start_runtime --role api
