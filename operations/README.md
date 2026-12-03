# Production runtime prerequisites

Automatic releases (publishing, deployer, backups, alerts, setup and recovery) are in [DEPLOYER.md](DEPLOYER.md).

This is combined PR 1 of the [revised CI/CD plan](../docs/ci-cd-automation-alternative.md).
It supplies production configuration and backend controls. It does **not** install anything on AWS,
publish GHCR images, take production backups, or enable deployments. Those steps remain separately tracked.

Local startup stays `docker compose up -d` from the repository root. The local file deliberately retains
development settings and startup migrations. Never overlay it onto the production file.

## Inventory and credentials before any server cutover

Abdul owns the GitHub `production` environment restricted to `main`, its secrets/variables, review/merge,
and server setup. The workflow that delivers those secrets is PR 2. Do not enter credentials in a PR.

Record these from the actual server, using read-only inspection first:

- Existing Compose project, service/container identities, image digests and architecture, DB revision,
  exact database/auth volume names, and absolute LinkedIn auth/backup paths.
- Every persistent file or volume the app needs. Never assume a Postgres dump covers auth/files too.
- Actual proxy, its routes, TLS/HSTS, forwarded-header/rate-limit settings, and the systemd frontend unit.
  Current code comments name Caddy; the supplied live audit reports nginx. The server config is authoritative.
- Available disk/RAM, space for two releases plus backup and scratch restore, recovery/downtime budgets,
  AWS credit expiry, incident owner, and an available responder at deployment time.

Create restricted root-owned runtime/state directories. Host runtime secret files and compatibility
records must be mode `0600` (or stricter); record directories must not be writable by other users.
Preserve the old secrets/configuration only while still valid and under an explicit retention policy.
Use a separate nonsecret `/var/lib/benchq-maintenance` directory, root-owned mode `0755`, with an
`ready` sentinel and an optional `active` marker, both mode `0644`: nginx must be able to stat them but
cannot create/delete them. Create `ready` before enabling the include; missing/inaccessible control
state fails closed with 503. Do not put the
marker inside the private secret directory. Keep the read-only mounted `DEPLOYMENT_STATE_DIR` separate
from runtime env/deployment credentials and place only nonsecret deployment/compatibility records there.

## Configuration contract

The future delivery job writes `/etc/benchq/runtime/deployment.env` for Compose interpolation and a
separate backend runtime env file. Values are installed once, then refreshed automatically on deploy or
rotation. Do not print `docker compose config` or `docker inspect` environment output: it contains secrets.
Use the validator below, which captures and checks resolved values without printing them.

Required interpolation values (these are names/descriptions, not usable default credentials):

| Variable | Value to supply |
|---|---|
| `BENCHQ_PROJECT_NAME` | Exact existing production Compose project |
| `BENCHQ_PLATFORM` | Verified platform, e.g. `linux/amd64` |
| `FRONTEND_IMAGE` | Reviewed GHCR frontend reference with `@sha256:` digest |
| `BACKEND_IMAGE` | Reviewed GHCR backend reference with `@sha256:` digest |
| `BACKEND_DIGEST` | `sha256:` digest matching `BACKEND_IMAGE` |
| `POSTGRES_IMAGE` | Existing Postgres 16 image written as `postgres:16…@sha256:…`; check the digest really is 16; no implicit DB upgrade |
| `BACKEND_ENV_FILE` | Absolute root-only runtime env file path |
| `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD` | Existing DB identity/credentials; no development fallback password |
| `DB_VOLUME` | Exact existing Postgres data volume |
| `CODEX_AUTH_VOLUME`, `ANTIGRAVITY_AUTH_VOLUME` | Exact existing provider auth volumes |
| `LINKEDIN_AUTH_DIR`, `BACKUP_DIR`, `DEPLOYMENT_STATE_DIR` | Existing absolute directories; Compose must not create them |

The backend file contains its production settings/keys and `DATABASE_URL`. Its connection must point to
`db` and match the configured DB, user, and existing password; URL-encode password characters as needed.
Changing `POSTGRES_PASSWORD` does not rotate a password inside an already-initialized DB volume.
Keep encryption-key/OAuth rotation separate from ordinary env delivery. Literal quoting, dollar signs,
and multiline handling must be covered by PR 2's delivery tests; never concatenate secrets into shell code.

The frontend gets only `BACKEND_URL=http://backend:8000` and the optional server-side `CSP_REPORT_ONLY`
toggle at runtime. Public build settings are baked in by CI. It receives no backend env file.

Validate without pulling images or starting services:

```sh
python3 operations/validate_compose.py --env-file /etc/benchq/runtime/deployment.env
```

Production images contain no source mounts or production secrets. API/worker/migration share one backend
digest. Only frontend port 3000 is published, on `127.0.0.1`; backend and DB have no published ports.
Volumes are explicitly external, so a misspelled name fails instead of creating an empty database.
Bind mounts refuse to create missing source directories. Keep backup retention outside image pruning.

## Backend identity, readiness, and migration ownership

Release CI must build `Dockerfile.backend` with `BUILD_SHA` set to the exact checked merged commit.
It is baked into `/opt/benchq/build-sha` and the OCI revision label. A dirty local/test build uses the
explicit `unknown` default. Production readiness refuses that unidentified build.

`GET /health` remains a DB-independent liveness endpoint and adds `commit` and `mode` (`validation` or
`serving`). It is not database readiness. Container-local checks additionally validate settings, a read-only
DB connection, schema compatibility, and API identity or a fresh live-worker state:

```sh
python -m backend.scripts.check_ready --role api
python -m backend.scripts.check_ready --role worker
```

Worker readiness checks its container-local process and metadata heartbeat; it does not run a business
job or send mail. Measure the freshness/readiness budget under real load before activation (T11).

Both start wrappers validate configuration, then call `backend.scripts.start_runtime`:

The API explicitly starts one uvicorn worker, preserving the current in-memory rate-limit model even
if `WEB_CONCURRENCY` is inherited. Keep one API container and one business-worker container; do not scale them
without the separate concurrency/rate-limit design changes.

- Default `BENCHQ_MIGRATION_OWNER=startup` preserves existing local startup migration behavior under
  the advisory lock. A failed migration never starts the application.
- `BENCHQ_MIGRATION_OWNER=deployer` suppresses startup upgrades and retains schema/config checks.
  The production Compose file explicitly selects this mode. An installed deployer must apply the
  explicit migration command before starting a release that needs migrations.
- `BENCHQ_VALIDATION_MODE=true` suppresses startup migrations regardless of owner. API startup skips
  seeds, scoring, business heartbeats, and provider warmups. All HTTP business routes are refused with
  the standard 503 problem response; only `GET /health` is allowed. Worker startup checks settings/schema
  but starts no scheduler, business heartbeat, or provider warmup.

The production file defaults to validation mode. Activation requires recreating API/worker with
`BENCHQ_VALIDATION_MODE=false`; a restarted process does not inherit an old process's paused state.
The selected release-check policy keeps production read-only throughout validation: successful
sign-in/session/API checks run on isolated synthetic data, while production business routes remain 503.
Only after read-only validation passes, record the activation boundary, recreate in normal mode, perform
normal-mode readiness while public maintenance is still active, then reopen traffic. Worker
processing starts when normal mode starts; any external effects after that point require reconciliation
if a later failure causes recovery. There is no live HTTP endpoint that disables validation.

For an explicitly approved migration, the installed deployer runs the `migrate` profile service once
using `python -m backend.scripts.db_upgrade`. Configuration is checked before the upgrade and the
existing advisory lock is retained. Do not run it until maintenance/draining and verified off-instance
backup procedures pass. Never enable unattended retries for a partial/uncertain migration.

## Exact rollback compatibility record

Unknown schemas remain refused by default. A future deployer may mount a root-owned, mode-0600 record
read-only at `/run/benchq/schema-compatibility.json` and set:

- `BENCHQ_SCHEMA_COMPATIBILITY_FILE=/run/benchq/schema-compatibility.json`
- `BENCHQ_MIGRATION_OWNER=deployer`
- `BENCHQ_IMAGE_DIGEST` to the exact verified running-image digest.

The JSON record has version `1`, `image_digest`, baked `image_commit`, `image_schema_revision`,
`database_revision`, and `evidence_digest` (the sha256 of the passing compatibility evidence).
All must identify one exact tested pair. Records for other digests, builds, image heads, or target
revisions, unknown builds, malformed/untrusted records, and missing evidence are refused. No Alembic
downgrade or automatic restore is invoked.

The runtime cannot authenticate its own registry digest: the trusted deployer must verify the manifest,
image provenance/digest, and evidence before writing the root-only record. It must test actual previous
API/worker images against the full pending migration chain and relevant new/old reads/writes. A record
is authorization derived from those tests, not evidence by itself. The prerequisite tests here verify the
enforcement mechanism; they do not certify an arbitrary future schema or the current old production image.
The initial pre-bootstrap image lacks this mechanism and is not eligible for post-migration image rollback.

## Maintenance and controlled cutover (T12/T13, not executed here)

1. Preserve and back up the inventoried DB/auth storage and current image/configuration/systemd target.
   Agree on measured downtime and incident ownership. Keep automatic deployment disabled.
2. Prepare the nonsecret control directory and root-owned `ready` sentinel first. If the verified proxy
   is nginx, include `nginx/maintenance.conf` in its existing HTTPS server block
   and validate with the host's `nginx -t` before an approved reload. Preserve TLS, rate limits,
   forwarded headers, and HSTS ownership; if HSTS is absent, resolve it with Abdul before cutover.
   If the proxy is Caddy, adapt and rehearse that server's equivalent instead of installing nginx.
3. Create the durable root-owned `/var/lib/benchq-maintenance/active` marker before draining/stopping all
   business writers. Verify public traffic returns 503 before stopping anything. The include returns
   503 while the marker exists or the `ready` sentinel is inaccessible, even across
   proxy restarts. There is no client-header bypass. Probe through an SSH tunnel to the private frontend
   port while maintenance is active; preserve the original TLS/proxy checks for the controlled reopening.
4. Stop/drain the old worker/API and all in-flight background work. Stop the systemd frontend before
   binding its port from Compose. Prefer a schema-unchanged first cutover; keep a tested fallback to
   the old systemd frontend and matching backend/configuration.
5. Validate image identities, configuration, and storage mappings. For pending migrations, verify the
   off-instance backup/restore first, run the candidate migration once, and verify its revision.
6. Start the standalone production Compose file in default validation mode, using the correct project
   and existing volumes. Check both readiness commands, private frontend/assets/health, and exactly one
   intended worker process. Schema-compatibility support must precede any reliance on old-image rollback.
7. Require the packaged images' isolated sign-in/session/API checks to pass. Complete production's
   read-only validation first: private anonymous HTML/assets/health and container readiness, with API
   business routes still 503 and the worker paused. Journal that validation is complete. Recreate
   API/worker in normal mode as a distinct activation phase, check identity/schema/readiness, and reopen
   public traffic after success. Public post-activation checks remain read-only; do not run synthetic
   sign-in writes against production. The deployer records the successful release atomically.
   Remove the maintenance marker only on success, never from an unconditional cleanup trap.
8. If anything is uncertain, keep maintenance, stop business writes, and alert. Apply the plan's tested
   image rollback or explicit incident recovery procedure. Reverting app images cannot recover lost data
   or unsend mail. Do not guess a migration state from an exit code or timeout.

These are review/rehearsal instructions, not authorization to change the live server. Production storage,
proxy inventory, actual image pairs, backup/restore drills, and resource measurements remain T09–T14 work.

## Local verification

```sh
python3 -m unittest discover -s operations/tests -v
docker compose up -d db-test
docker compose exec -T backend python -m pytest backend/tests -q -o asyncio_mode=auto -m "not live" -p no:cacheprovider
```

The operations tests resolve synthetic configuration and test the nginx maintenance include in an
isolated container, including persistence across proxy restart. They do not access a production account.
The backend suite uses its existing `_test` database guard; never invoke pytest via an app-importing wrapper.

The previously reported 163 focused checks are reproducible with this exact command:

```sh
docker compose exec -T backend python -m pytest backend/tests/test_deployment_controls.py backend/tests/test_worker.py backend/tests/test_production_config.py backend/tests/test_security_headers.py backend/tests/test_error_responses_lint.py backend/tests/test_error_detail_lint.py backend/tests/test_secret_lint.py -q -o asyncio_mode=auto -m "not live" -p no:cacheprovider
```

PR CI also runs operations checks and builds both Linux amd64 images when runtime inputs change;
`CI required` includes all applicable image/operations results. The packaged backend check runs with
no source/configuration mounts against a fresh isolated Postgres container, runs the deployment tests
inside the root-owned image so hosted-runner UID differences cannot skip trusted-record acceptance,
using a separate `_test` database because pytest deliberately clears migration-seeded rows;
confirms production-mode validation (with synthetic settings only) leaves
database content unchanged, then checks sign-in/session/sign-out only on that disposable database:

```sh
node scripts/qa/backend-docker/smoke.mjs benchq-backend:ci linux/amd64
```

The image must carry the exact checked `BUILD_SHA`. Local native-arm64 builds can pass `linux/arm64`
as the script's third argument; they do not substitute for CI's production-platform amd64 build.
No image is published and no production secrets are used by these PR checks. GHCR distribution and
merged-main deployment remain PR 2 work.
