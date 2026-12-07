# Revised CI/CD implementation plan: Docker, GHCR, and immediate deployment

Direction selected by the user on **2026-12-02**. Implementation is underway; production automation is not enabled.

The original plan remains in [ci-cd-implementation-steps.md](ci-cd-implementation-steps.md).
The original remains available for comparison. Repository ownership and review rules still apply to
implementation and infrastructure changes.

Goal: approved changes merged to `main` reach production automatically, including compatible database
migrations. Validate the exact merged commit, publish separate frontend and backend images to GHCR,
and deploy immediately after release checks pass. Routine releases require no manual migration command,
key entry, or redeploy. Failed checks, unsafe migrations, or uncertain state hold deployment and alert
the owner. There is no 1 PM or 4 PM timer. Releases can interrupt recruiters during working hours.

## Choice between the plans

| Decision | Original plan | This alternative |
|---|---|---|
| Deployment trigger | 4 PM IST on staffed weekdays | Release checks pass for the exact merged `main` commit |
| Frontend | systemd and downloaded build | Separate Next.js Docker image |
| Distribution | Backend image and frontend tarball | Both images in GHCR, referenced by immutable digest |
| Pending migrations | Hold automatic deployment; release manually | Test, back up, and apply eligible migrations automatically |
| Migration policy | Migration releases use a manual recovery procedure | Backward compatibility is required for automatic deployment |
| App rollback after migration | Not assumed safe | Allowed only when the previous app is tested against the resulting schema |
| Database restore | Manual recovery | Still an incident decision, not an automatic failure response |
| Human involvement | Every migration release | Initial setup, reviews, blocked releases, and incidents |

## Repository findings and target runtime

The current structure supports separate images without moving folders:

```text
BenchQ/
  src/                 Next.js frontend source
  public/
  package.json
  next.config.ts
  backend/             Python API, worker, and Alembic migrations
  Dockerfile.backend
  docker-compose.yml   Development setup
```

The backend is beside `src/`, not inside the frontend source tree. Target runtime:

```text
Internet -> host reverse proxy :443 -> loopback frontend port -> frontend container
                                                        -> backend:8000
Compose network: frontend, backend, worker, db
API, worker, and one-shot migration command use the same backend image digest.
```

Observed implementation requirements:

Current main (`466dbfee`) names **Caddy** in `next.config.ts`, while the supplied live-site audit reports
**nginx**. T09 must establish the actual server routing/TLS/HSTS configuration before
cutover. Preserve the verified existing proxy; no proxy migration is requested by this plan.

- `.dockerignore` currently excludes everything except `backend/`. Introduce separate Dockerfile-specific
  ignore rules and narrow COPY instructions; exclude env files, backups, credentials, and auth storage.
- Add a multi-stage `Dockerfile.frontend`, using Node 22, the locked pnpm version, and `pnpm build`
  (`next build --webpack` today). Enable standalone output; include `public` and `.next/static`.
  Run the runtime image as nonroot, listening on the container interface.
- Keep host reverse proxy/TLS initially. Publish the frontend port on loopback only; keep backend and DB
  private unless an explicitly required host-only endpoint is retained. Test origins, proxy headers,
  secure cookies, and server-side session requests. Preserve existing persistent volumes explicitly.
- Build and smoke-test both images for the server's verified platform, expected `linux/amd64`.
  The CI host does not need identical hardware or host-installed Node; the image packages its runtime.
- Publish both images to GHCR, with commit tags for discovery and digests for deployment/rollback.
  Default to private packages with narrowly scoped server pull credentials. No frontend Release tarball,
  production `pnpm install`, or production image build is needed.
- Retire `benchq-frontend` during a rehearsed Docker cutover. No frontend `current` symlink is needed.
  Container restart policies handle runtime restarts after reboot.
- Use a separate production Compose file: no source bind mounts, test DB, development mode, or fallback
  development passwords. Do not recreate or rename the production DB/auth volumes accidentally.
- API and worker start scripts now use the common runtime helper: local startup still migrates by
  default, while production delegates explicitly. Schema mismatches still fail unless a trusted exact-pair
  record authorizes them. Normal API startup seeds/launches background work; validation mode skips it.
- Existing CI is PR-only. Release CI must validate the exact merged `main` commit as well.
- Abdul and the backend owner review their areas. Existing CODEOWNERS covers `.github/` but not
  `operations/`; PR 1 adds explicit CODEOWNER coverage for operations and backend deployment controls.

## Frontend build settings and backend secrets

Configuration decision requested on 2026-12-02: supply frontend settings automatically during every
build, and store backend runtime secrets in GitHub Actions Secrets. Enter credentials once during
setup and update them when rotated; routine deployments must not prompt for keys.

| Configuration | Source | When used |
|---|---|---|
| Approved nonsecret `NEXT_PUBLIC_*` settings | GitHub Actions production variables | Frontend build; values are embedded in browser bundles |
| Frontend `BACKEND_URL` | Approved nonsecret production configuration | Build for rewrites and runtime for server-side requests |
| Backend API/worker passwords and provider keys | GitHub Actions production secrets | Secure delivery to server; injected when containers run |
| Other backend runtime settings | Explicit production configuration | Delivered with the runtime configuration |

Use the same approved frontend configuration for each production build. Validate required values,
record a nonsecret configuration version in the release manifest, and rebuild when compiled settings
change. Never place credentials in `NEXT_PUBLIC_*`. Set frontend `BACKEND_URL=http://backend:8000`
at build time for rewrites and at runtime for server-side authenticated requests. The host's loopback
address is not the backend's address from inside the frontend container.

GitHub Secrets are available to authorized workflow jobs, not directly to running server containers.
The production deployment job must deliver them explicitly:

1. Use the GitHub `production` environment, restrict deployment to the trusted `main` workflow, and
   explicitly map the required secrets into the deployment job. Build and pull-request test jobs do
   not need production backend credentials. Avoid a required per-release approval if unattended
   deployment is the selected policy; preserve normal PR review requirements. Verify server identity
   and use a restricted deploy identity with a root-owned helper for privileged operations.
2. Transfer the runtime configuration over an authenticated, encrypted connection to a root-owned
   server staging location outside the repository and release artifacts. Use restrictive directory
   access and file mode `0600`; serialize values safely without shell interpolation or secret output.
3. Bind the staged configuration to the candidate release and a configuration version. Mark it ready
   only after delivery and validation succeed. A missing required secret holds the candidate; never
   replace a working configuration with an empty or incomplete file.
4. At deployment time, the exclusive deployer lock covers configuration activation as well as image
   switching. Validate the staged configuration, inject it into the API, worker, and migration container,
   and recreate affected containers so they receive the values. Preserve the previous configuration
   securely for rollback where its credentials are still valid. Do not roll back revoked credentials
   or assume changing an app variable rotates an existing database password.
5. Keep the active server configuration available across restarts, so a host reboot or container
   restart does not require GitHub access or re-entering credentials. Remove transient runner files
   and expire staged/previous configuration under a separate secret-retention policy.

Never put backend secrets in Dockerfile `ARG`/`ENV` instructions, image layers, frontend bundles,
release manifests, release assets, caches, or logs. Runtime container environment variables remain
visible to privileged host/Docker administrators; this design does not hide keys from server admins.
Changing a GitHub secret requires a configuration-delivery run and container recreation to take effect;
GitHub does not push secret changes into running containers automatically. Provide a trusted configuration
refresh workflow that redeploys the current approved digests and recreates affected containers without
requiring a code change. Provider OAuth sessions
and persistent authentication volumes need their own lifecycle; environment keys do not replace them.

Rehearse missing-secret rejection, quoting/multiline serialization, host restart, rotation, and rollback
without printing secret values. The server configuration-delivery job and its authentication are
implementation work, not configured by this document.

References: [GitHub Actions secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)
and [Docker build secret handling](https://docs.docker.com/build/building/secrets/).

## Immediate workflow trigger and release ordering

Add `.github/workflows/release.yml`, triggered by pushes to `main`. Run required frontend/backend checks
and affected extension checks on the exact merged SHA, then build and smoke-test both candidate images
using production frontend settings and test backend credentials. Publish only complete, passing releases.
Pin action SHAs and supported base images, use job timeouts, and grant minimal per-job permissions.

Serialize the production compatibility/publish/deploy stage. Never cancel an active production migration
when a newer commit arrives. Read authenticated current deployment state and test migrations against
that exact baseline before marking a candidate ready. Deliver manifest/configuration and invoke the
server deployer immediately after all gates pass; no timer or clock-time restriction remains.

The server lock and persistent journal are authoritative even after workflow disconnect. Recheck the
baseline under the lock. If it changed during testing, regenerate compatibility evidence or hold and
alert. Reject stale workflows trying to deploy older commits. GitHub concurrency is not a durable queue:
newer candidates may replace pending ones only when their tested migration range includes everything
since the last successful release. Rehearse rapid merges and interrupted workflows.

Authenticate release provenance and verify manifest integrity; do not trust an arbitrary manifest URL.
Provide an emergency disable control for new deployments without killing an in-flight migration. Assign
incident response coverage whenever merges can deploy, including during recruiter shifts. Record measured
deployment, migration, health-check, backup/restore, and rollback budgets before enabling automation.

## Migration rules for automatic deployment

Use **expand and contract**: introduce compatible structures first, migrate application usage in later
releases, and remove obsolete structures only after the rollback target no longer depends on them.

- Existing columns and behavior needed by the previous app must remain usable. Additions must account
  for existing rows and for writes made by both the new app and the rollback version.
- Renames, drops, new constraints, and data transformations need explicit compatibility review. An
  additive change alone is not proof that rollback is safe.
- Large backfills, long locks, and nontransactional operations require a separately reviewed procedure
  and duration budget. They are held outside the routine automatic path until an automated procedure is proven.
- Test the entire pending migration chain from the live production revision, not just the newest migration.
- Test both the new app and the exact rollback API/worker images against the resulting schema, including
  relevant reads and writes. CI uses synthetic fixtures, not production personal data.
- Keep Alembic revisions in one line and supply the repository-required `downgrade()`. The automatic
  recovery path does not depend on running a downgrade.
- Migration execution belongs to one deployer command. API and worker startup must not independently
  upgrade the database once this alternative is enabled.

**Rollback bootstrap requirement:** API and worker still default to `check_schema_at_head()` strict
revision equality. PR 1 now supplies a narrow deployer-controlled exception for one tested image/revision
pair; see [the runtime contract](../operations/README.md). This code must receive backend-owner review
and be deployed before relying on migration rollback. The existing pre-bootstrap production image has
no such support and remains ineligible. The runtime record is authorization from verified evidence, not
a substitute for actual previous/candidate image tests; hold releases without that evidence.

Create isolated Postgres at the production starting revision, seed synthetic representative fixtures,
upgrade with the candidate command, check revision/data integrity, then start both the new and actual
previous API/worker images against it. Test relevant reads and writes, including data produced by the
new version. Do not contact real providers or use production personal data in ordinary CI.

The release manifest records the commit, workflow identity, both image digests/platform, nonsecret
configuration version, expected migration revision, tested starting revision, rollback image pair,
required check results, and compatibility evidence. If the
live revision or rollback target differs from those tested, hold the release and regenerate the evidence.
Review plus tests determine eligibility; do not infer migration safety solely from filenames or SQL keywords.

## Backup's role

A pre-migration backup is the recovery point if a migration damages data or leaves the database
incompatible. It is not used for an ordinary app rollback, and its existence does not make a destructive
migration safe.

For every release with pending migrations:

1. Prepare the artifacts and complete all checks that do not require downtime.
2. Put the app in maintenance mode, stop and drain the API and worker, and prevent other writers.
   Confirm the old processes and in-flight writes have stopped before continuing.
3. Take a PostgreSQL backup and save its source revision, deployed commit, and timestamp.
4. Copy it to encrypted storage off the instance, with restricted access. Verify upload integrity and
   restore it to an isolated scratch database using the required roles and extensions; check the
   revision and representative data integrity before accepting it as this release's recovery point.
5. Keep production writes paused through migration and deployment validation.

If backup, upload, or restore verification fails, do not migrate. Resume the previous release only if
the database is confirmed unchanged. Scratch verification handles production data: restrict access,
disable jobs and outbound integrations, avoid personal data in logs, and clean up after verification.
Measure the downtime this adds before approving automatic rollout.

Migration backups do not replace regular backups. Establish a separate scheduled backup policy and
restore drills for corruption, accidental deletion, or server failure unrelated to deployments.
Record retention and recovery targets before enabling this alternative; protect backups from release pruning.

Inventory files/auth storage separately: a Postgres backup does not protect every persistent volume.
Keep production backup data out of ordinary GitHub CI. Measure dump/upload/scratch-restore overhead on
production-sized resources. If verification exceeds agreed downtime or capacity, hold rollout and redesign
the backup approach; do not silently remove verification.

Before pulling, check disk headroom for current, candidate, previous images, unpacked layers, logs,
backup, and scratch restore. Image size does not predict RAM. Load-test representative frontend/API/worker,
résumé/AI, and DB activity, including scratch restore pressure. Monitor RAM, CPU, disk, OOM/restarts, and
readiness after deployment. Record measured limits; do not assume the existing host has enough capacity.

## Automatic deployment sequence

**Release-check decision (2026-12-02): production remains read-only throughout validation.** Successful
sign-in/session/API-flow checks run only against isolated synthetic test data, using the packaged images.
Production validation permits backend `GET /health`, read-only container readiness, and anonymous frontend
HTML/static assets. Business API routes must return 503. Do not switch the API to normal mode just to
exercise sign-in against production while claiming writes remain paused.

1. Acquire an exclusive deployment lock. Read the last successful release and current database revision.
   Refuse another run if an earlier deployment has unresolved migration or recovery state.
2. Accept the ready `main` release from the workflow. Verify trusted manifests, immutable artifact identities, and required
   checks for every intervening release. Missing, failed, or bypassed checks hold deployment.
3. Pull both image digests and run API/worker configuration validation against staged server configuration.
   Current main provides `backend/scripts/check_config.py`; reuse and verify its role-specific behavior. Check disk capacity
   for current, candidate, rollback artifacts, backup, and scratch restore.
4. Verify migration eligibility and the tested live-revision/rollback-image pair. Persist a deployment
   journal with old/candidate image pairs, configuration versions, database revision, and each completed step.
5. Enter maintenance mode and stop/drain the worker and API. For pending migrations, complete the backup
   procedure above, then run the explicit migration command once with the candidate image.
6. Confirm that the database reached the manifest's expected revision. Activate candidate configuration
   and start candidate frontend/API and a paused worker using the selected image digests.
7. While validation mode remains enabled for both API and worker, verify anonymous frontend HTML/assets,
   proxied `/health`, the expected commit/schema, read-only readiness, and exactly one paused worker.
   Verify business API routes are refused with 503. Require passing isolated sign-in/session/API-flow
   evidence from the image checks; do not exercise those writes on production. API seeds/background
   work and worker jobs must remain suppressed until this validation phase is complete.
8. Journal validation completion. Then recreate API/worker in normal mode while public maintenance still
   holds, explicitly beginning the activation/write phase. Check normal readiness, reopen public traffic,
   and verify public read-only health/assets. Write the successful release to
   `DEPLOYED_COMMIT`, and send a success alert. Retain current and previous artifacts; prune older artifacts
   only after success. Preserve the migration journal and backup according to retention policy.

PR 1 supplies the tested nginx maintenance include and API/worker validation controls. Installing them
on the actual server, generating release evidence, and durable deployer/probe integration remain T06/T09–T13 work. Prevent writes from direct callers and external writers as well as browser
traffic, and drain in-flight requests/jobs. Persist maintenance state across restart. The deployer must
reconcile safely after SSH loss, runner cancellation, or host reboot, without blindly replaying a migration.
Routine deployments can have downtime; this plan does not promise zero-downtime migration.

## Failure and recovery behavior

| Failure | Automated response | Human action |
|---|---|---|
| Before production changes | Hold candidate and alert; leave current release serving | Resolve failed checks or configuration |
| Backup fails before migration | Confirm unchanged DB, resume previous services, alert | Repair backup/verification failure |
| Migration fails and a complete transaction rollback is confirmed | Verify original revision and integrity, resume previous services, alert. The deployer cannot confirm this, so it keeps maintenance on instead (`operations/DEPLOYER.md`) | Investigate migration |
| Migration result is partial or unknown, including interrupted execution | Keep maintenance mode and processing paused; alert; block retries | Inspect state, then choose corrective migration or restore |
| App validation fails without a schema change | Restore previous image pair and valid configuration; verify before reopening; alert | Investigate release |
| Migration succeeds but app validation fails | Stop candidate API/worker; restore tested previous image pair and valid configuration; keep upgraded schema; verify and alert | Investigate release; intervene if rollback fails |
| Corruption or incompatible schema is detected | Keep writes paused and alert; do not blindly roll back images | Choose fix forward or backup restore plus matching app artifacts |

Do not automatically restore the production database or run `alembic downgrade` after an arbitrary
failure. Restoring can discard writes made after the backup, especially if a problem is detected after
traffic resumes. Recovery requires an explicit incident decision and a rehearsal of the chosen procedure.
Every command has a timeout, but a timeout does not prove a migration rolled back. Inspect the actual
database state before resuming services. Rollback failures remain in maintenance mode and alert the owner.
Reconcile external effects during recovery: restoring Postgres cannot undo already-sent mail. Use a
bounded post-release observation period; resumed business writes and later failures still require these
same compatibility and data-loss checks.

## Implementation and rollout

### Two-PR delivery plan

Updated by user decision on **2026-12-02**: combine frontend packaging and deployment prerequisites
in the first PR. The automation is the second PR. The original eight-PR breakdown is replaced by this
table; task IDs stay stable so completion evidence is preserved.

| PR | Scope | Tasks | Merge/activation rule |
|---|---|---|---|
| **PR 1 — App packaging and deployment prerequisites** | Separate images, one-command local Compose startup, production Compose/routing, configuration/readiness checks, schema compatibility, and configurable migration ownership | T01, T02, T03, T04, T07 | Same branch/PR; tasks do not wait for individual merges. Preserve current local startup behavior and keep production migration ownership unchanged until the deployer is installed and rehearsed. |
| **PR 2 — CI/CD automation** | Merged-SHA checks, GHCR publishing, runtime-secret delivery, deployer, backup verification, alerts, tested rollback, and deployment/configuration-refresh workflows | T05, T06, T08 | Starts after PR 1 merges; keep automatic deployment disabled until rollout acceptance. |

This grouping supersedes the earlier per-task PR boundaries. Within a PR, complete dependency tasks
in order without requiring separate merges. The repository's no-stacked-PR rule applies between the
two PRs. Backend and CODEOWNER review requirements remain. Abdul owns creating the GitHub production
environment restricted to `main`, its environment secrets/variables, and reviewing/merging the PRs;
these are assigned setup tasks rather than an unresolved access concern.

### Implementation tracker

Last updated: **2026-12-03**. Status: **PR 1 merged; PR 2 implemented on `feat/cicd-automation`, awaiting
review**. [PR #178](https://github.com/AbdulMuqtadir916/BenchQ/pull/178) (merged as `6161cc75`) is PR 1. PR 2
uses AWS SSM for server access, S3 for off-server backups and a Slack webhook for alerts (chosen 2026-12-03);
setup and limits are in [operations/DEPLOYER.md](../operations/DEPLOYER.md). Publishing and deployment are off.
The PR 1 notes below are history. The user selected read-only production validation; scoped commits contain only CI/CD
work. Unrelated cost guides, `aws-setup.md`, and QA files are excluded. Base main is `466dbfee`, merged in
`1be50143`. Hosted CI passed on `75f3606e`; the review fixes below need their own CI run. Production is unchanged.
Next: review PR 2, then **T09**. T09–T16 remain uncompleted setup/rollout tasks.

**Review fixes (2026-12-03):** startup migration failures log their masked message and traceback; standalone
output is limited to the frontend image, so a host `next start` is unchanged; readiness reports its own refusal
reason; production Compose requires the database user and name; the README says to rebuild after a pull.
Local checks: typecheck, lint (two existing warnings), 1,144 frontend tests, 7 operations checks, frontend
image smoke check, and the full non-live backend suite pass.

Use `[x]` only when a task's exit criteria and applicable checks pass. Local implementation, PR merge,
and production activation are distinct states. After completing a task, record evidence, update the
next-task pointer, and start the next unblocked authorized task. Record blockers explicitly. Do not
include credentials, personal data, or sensitive command output in evidence. Update before handoff.

| ID | State | Evidence / remaining work |
|---|---|---|
| T01 | Done locally; review/merge pending in combined PR 1 | Node 22.23.4 Linux amd64 nonroot image built. Standalone/static assets, health/API routing, cookie forwarding, security headers and fresh script CSP nonces pass. Current-main typecheck and 1,143 tests / 144 files pass. Lint has no errors and two existing extension warnings. User also confirmed the local application works. |
| T02 | Done locally; review/merge pending | T02a verified: `docker compose config --quiet`, frontend build, and repeatable `docker compose up -d` pass. Compose owns frontend/API/worker/DB; frontend/API/DB healthy, one worker running. Frontend restart policy is `unless-stopped`; sign-in/health return 200 and signed-out auth returns 401. Existing 24 active firm users and one admin preserved. T02b now supplies `operations/compose.production.yml`, fail-closed configuration validation, tested nginx maintenance include, cutover runbook, and CODEOWNERS. Seven isolated operations checks pass. Actual server volume/proxy inventory remains T09; live cutover remains T12. |
| T03 | Done locally; review/merge pending | Exact tested-pair authorization, root-only record checks, immutable baked build identity, and strict default schema rejection added. Actual per-release image/data compatibility evidence still belongs to T05/T11. |
| T04 | Done locally; review/merge pending | Validation-only API/worker startup, business-route 503 gate, worker process/freshness checks, read-only DB/API identity readiness, and backend commit/mode health fields added. |
| T07 | Done locally; review/merge pending | Common startup helper preserves local migration default, suppresses it for validation/deployer ownership, and never execs the app after migration failure. Production activation remains T13. |
| T05 | Implemented; review pending | `release.yml` reuses CI on the merged commit, publishes both images, tests the production baseline and writes the manifest. Compatibility test run locally with real images and a throwaway probe migration. No workflow run or GHCR push yet. |
| T06 | Implemented; review pending | `operations/deployer/`: lock, journal, configuration versions, capacity checks, verified off-server backup, rollback, Slack alerts. Decisions tested against a fake host; database, backup and restore commands run against a throwaway Postgres. No server or AWS run. |
| T08 | Implemented; review pending | Deploy and configuration-refresh jobs call restricted SSM documents; serialized, never cancelled, off behind two repository variables. Rotation and concurrency rehearsals remain T11. |
| T09–T16 | Pending | Assigned setup, rehearsals, acceptance, activation, and handoff below. |

**Verification evidence (2026-12-02):**

- Full non-live backend suite: **7,281 passed**, 46 skipped, 48 deselected, 10 expected failures; six
  existing warnings. Final startup/readiness refinements additionally passed **163 focused checks**
  (exact command in `operations/README.md`). The user independently reran the final suite and reported
  **7,289 passed**, 46 skipped and 10 expected failures, with no failures.
- Production Compose/maintenance contracts: **7 passed**, including an unprivileged nginx worker,
  marker persistence through proxy restart, and fail-closed missing control state.
- Docker backend build checks: no warnings. Actual native Linux arm64 backend image now builds;
  source commit `1be50143e7c157d2d2f20d48407270bfdec8248f` baked in. Its image-only check passes with
  zero source/configuration mounts: production-mode validation leaves disposable DB content unchanged;
  deployment tests run inside the root-owned image on a separate test database, including trusted-record acceptance;
  functional sign-in/session/sign-out passes only on isolated synthetic data. PR CI adds Linux amd64 backend/frontend
  builds and isolated image checks, plus operations checks, all gated by `CI required`. Workflow syntax
  passes actionlint. No GHCR publication/deployment workflow is introduced by these PR checks.
- Recreated the local API/worker using `docker compose up -d --wait`; all four app services healthy.
  Both container readiness commands pass; frontend sign-in and health return 200, signed-out auth 401.
  Local API/worker now use the newly built image, not the November image; `/health` reports the baked
  `1be50143` commit and `serving` mode. Existing 24 active firm users, one admin, six firms, and schema
  revision `0036` remain intact. The frontend Linux amd64 image build and smoke check also pass.
- The disposable test DB was stopped after verification. No production access, image publishing,
  secret delivery or database restore was performed. Scoped commits and updating the existing draft
  are part of closing the review; it remains a draft until normal review is complete.

**Combined PR 1 — app packaging and prerequisites**

- [x] **T01 — Frontend Docker packaging.** Separate build context, digest-pinned multistage image,
      standalone output, static/public assets, public build inputs, nonroot runtime, and repeatable
      packaging smoke checks. Real production reverse-proxy/TLS acceptance remains rollout work.
- [x] **T02 — Whole-app Compose and production runtime implementation.** Local `docker compose up -d` starts frontend,
      API, one worker, and DB. Add restart/health behavior and retain optional test/tool profiles. Complete
      separate production digest-based Compose, preserve actual volumes and host proxy/TLS ownership,
      provide maintenance/cutover configuration, and add operations CODEOWNERS. Depends on T01 completion,
      not a separate merge. Local startup alone does not complete the production portion of T02.
      - [x] **T02a — Local full-app startup.** Compose manages `benchq-frontend-1`, API, one worker,
        and DB; restart/health checks and real local backend routing verified on 2026-12-02. README and
        packaging guide document the command, rebuild behavior, and hot-reload alternative.
      - [x] **T02b — Production runtime implementation.** Digest-based manifest, explicit existing-volume
        mapping contract, fail-closed nginx maintenance include/cutover runbook, and operations ownership
        implemented and verified with seven isolated checks. Actual server mapping/proxy verification is T09;
        production cutover remains T12.
- [x] **T03 — Backend schema-compatibility gate.** Exact digest/build/head/target/evidence authorization
      with root-only metadata and strict default refusal implemented. Disposable-DB tests cover API/worker
      startup with matching and missing records. Actual previous/candidate image reads/writes for each
      future migration remain mandatory in T05/T11; this does not certify the old production image.
- [x] **T04 — Backend deployment controls.** Configuration checks, baked build identity, read-only
      readiness, fresh worker-process state, and validation-only startup implemented. Tests confirm no
      validation SQL writes, seeds, scheduler, business heartbeat, or provider warmups. Live local API/worker
      readiness passed after recreation. The packaged backend image check requires the checked baked commit and forbids source mounts;
      production readiness refuses unknown builds. Actual per-release image digests remain a T05 gate. Backend-owner review pending.
- [x] **T07 — Configurable migration ownership implementation.** Shared runtime helper preserves local
      startup upgrades, skips them for deployer/validation modes, validates before executing, and never
      starts the app after migration failure. API is explicitly one process. Production defaults on the
      existing server are unchanged; the installed deployer takes ownership only during T13.

**PR 2 — CI/CD automation; after PR 1 merges**

- [ ] **T05 — Merged-SHA checks, image publishing, and manifest.** Build/smoke-test both images, publish
      GHCR digests, authenticate release identity, and collect exact production-baseline compatibility
      evidence. Test failure gates, permissions, ordering, and superseded releases. Deployment disabled.
- [ ] **T06 — Deployer, runtime delivery, backup verification, rollback, and alerts.** Durable journal,
      exclusive locking, secure configuration activation, capacity checks, isolated restore verification,
      deployment/rollback, and independent alerts. Depends on T05's manifest contract, not its own merge.
- [ ] **T08 — Deployment and configuration-refresh jobs.** Wire trusted jobs to the server helper;
      exercise rotation and stale/concurrent workflows. Depends on T06 and merged PR 1 prerequisites.
      Retain the disable gate until acceptance. No per-release manual approval or timer is introduced.

**Setup and rollout — not extra PRs**

- [ ] **T09 — Inventory production and record owners (Abdul; still unverified).** Verify actual platform,
      proxy, revision/digests, volumes/auth/files, capacity, AWS credits/expiry, responder and escalation.
      Do not infer the live proxy from code comments alone or assume local storage exists on the server.
      - [ ] Verify exact `DB_VOLUME`, `CODEX_AUTH_VOLUME`, and `ANTIGRAVITY_AUTH_VOLUME` identities.
      - [ ] Verify existing `LINKEDIN_AUTH_DIR`, `BACKUP_DIR`, and private `DEPLOYMENT_STATE_DIR` paths,
        ownership and permissions; verify the separate nginx maintenance control directory if applicable.
      - [ ] Identify used/unused provider auth. Preserve existing data; any empty storage for an unused
        provider needs an explicit one-time setup decision, never silent creation during deployment.
      - [ ] Confirm actual proxy/TLS/HSTS and measured image/backup/scratch capacity before cutover.
- [ ] **T10 — Prepare credentials, storage, and disabled deployer.** Abdul configures GitHub `production`
      environment secrets/variables and branch restriction, registry/deployment access, and reviews the
      setup. Configure off-instance backups/retention, alerts, and restricted host helper; install the
      reviewed deployer with automation off and initialize actual state. Depends on T06 and T09.
- [ ] **T11 — Isolated recovery rehearsals and measured budgets.** Exercise migration/partial failure,
      rollback/failed rollback, backup/upload/restore verification, actual restore, disconnection/reboot,
      rapid/stale/concurrent jobs, secret rotation, and alerts. Measure downtime and capacity. Depends on
      T03–T06 and T08; keep production data out of ordinary CI.
- [ ] **T12 — Controlled frontend Docker cutover.** Verify backup, preserve actual proxy routing and
      volumes, retire systemd frontend with fallback, avoid duplicate workers, and prefer unchanged schema.
      Depends on T01–T06 and T09–T11.
- [ ] **T13 — Activate compatibility and deployer-owned migrations.** Deploy compatibility support before
      relying on old-image rollback; switch migration ownership only with an installed/tested deployer.
      Verify actual revision and journal. Depends on T07 and T10–T12.
- [ ] **T14 — Close acceptance checks.** Attach evidence/reviews and resolve blockers; use controlled
      acceptance runs while general deployment remains disabled. Depends on T08 and T11–T13.
- [ ] **T15 — Enable immediate deployment.** After T14, verify approved normal and compatible migration
      releases deploy after CI with no timer, recurring key entry, or manual migration command.
- [ ] **T16 — Observe and hand off.** Record active nonsecret release/schema/configuration identities,
      verify restart/retention behavior and alerts, and document incident ownership. Depends on T15.

Use existing `backend/scripts/db_upgrade.py` as the explicit migration command's starting point.
No DB model change is needed for this infrastructure work. Do not blindly retry a failed migration.
All remaining validation/recovery requirements elsewhere in this plan still apply; combining PRs does
not remove them. Finish both combined PR 1's checklist and required review before beginning PR 2.

Server setup and activation:

1. Inventory actual CPU/platform, reverse proxy/systemd paths, Compose project/volume names, live DB revision,
   persistent auth/files, disk/RAM, existing release identity, and AWS plan/credits/expiry. Do not assume
   local Compose matches production.
2. Configure GitHub production variables/secrets, private GHCR pull access, verified deployment connection,
   restricted host helper, encrypted off-instance backups, retention, and alerts. Name an incident owner
   and escalation path available whenever releases can run. No recurring manual key entry is required.
3. Record measured downtime, migration/lock timeout, health/rollback, backup/restore, and resource budgets
   before activation. These are not yet proven; measure them using production-sized resources.
4. Install the deployer with automation disabled; initialize trusted state from the actual production
   artifacts and schema. Take and verify an off-instance backup before the first cutover.
5. Rehearse in isolated infrastructure. Do not alter the development database to simulate migration states.
   Use the standard `python -m pytest` entry point for backend tests.
6. Perform a controlled frontend Docker cutover with a rollback path to the current systemd frontend.
   Keep this cutover schema-unchanged where possible; avoid duplicate workers and preserve volumes.
   Deploy compatibility support before relying on post-migration old-image rollback.
7. Activate removal of startup upgrades only when the installed deployer can migrate before starting
   those images. Never leave startup migration disabled without an available migration owner.
8. Enable immediate workflow-driven deployment after the acceptance checks pass. Install no timer.
   Keep an emergency disable control, durable recovery journal, and incident procedure.

AWS Free account plans currently end after six months or credit exhaustion, whichever comes first.
Verify actual account status, configure advance alerts, and arrange paid billing or alternative hosting
before expiry. CI/CD cannot prevent hosting expiry. Preserve off-instance recoverability.

## Acceptance checks before enabling

- [ ] Images run on the verified production platform, without embedded backend secrets or dev source mounts.
- [ ] Production-like reverse proxy/TLS verifies static assets, API paths, origin checks, proxy headers, secure
      cookies, sign-in, and server-side authenticated requests.
- [ ] Production-like functional auth/API tests use isolated synthetic data. Production validation stays
      read-only until explicitly completed; normal-mode activation and its possible writes are journaled separately.
- [ ] Exact merged-SHA checks, manifest trust, digest validation, missing-secret rejection, multiline
      serialization, configuration refresh, rotation, and restart persistence work.
- [ ] Full pending migration chain, candidate read/write checks, and exact previous API/worker restart
      on the upgraded schema pass; unknown schemas and ineligible migrations hold deployment.
- [ ] Backup upload/verification failure stops migration; off-instance restore drill succeeds; measured
      downtime and resource use meet recorded budgets.
- [ ] Failed/partial/interrupted migration, health failure, failed rollback, connection loss, host reboot,
      rapid merges, stale workflow, concurrent deployment, and independent alerts are exercised.
- [ ] Maintenance prevents business writes and uncontrolled background activity; only one business worker
      runs; database/auth volumes survive deploy, restart, and rollback.
- [ ] Normal and compatible migration releases deploy automatically after checks pass at any time,
      without a manual key prompt, deployment command, or per-release approval step.
- [ ] Backend/CODEOWNER reviews complete, emergency disable works, and an incident responder is assigned.
- [ ] Original plan remains unchanged.

## Responsibilities after selection

| Responsibility | Owner |
|---|---|
| Selected direction; agree on recovery/downtime limits and infrastructure setup | You, with Abdul's review |
| Review code, schema compatibility, and migration ownership | Abdul and the backend owner under repo rules |
| Build, validate, publish, back up, migrate, deploy, and eligible app rollback | CI and the server deployer |
| Respond to held releases, unknown migration state, corruption, or failed rollback | Named deployment owner |
| Decide and execute a production database restore or corrective migration | Incident owner with the backend owner |

The implementation is complete only when routine migration releases are automatic, recovery drills
pass, alerts reach an available person, and measured downtime stays within the agreed budget.

## Implementation references

- Installed Next.js [deployment guide](../node_modules/next/dist/docs/01-app/01-getting-started/17-deploying.md),
  [standalone output](../node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/output.md),
  and [environment variables](../node_modules/next/dist/docs/01-app/02-guides/environment-variables.md).
- [Docker Compose networking](https://docs.docker.com/compose/how-tos/networking/)
  and [build secret handling](https://docs.docker.com/build/building/secrets/).
- [GHCR distribution](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
  and [AWS plan lifecycle](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html).
