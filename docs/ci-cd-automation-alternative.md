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
Internet -> host nginx :443 -> loopback frontend port -> frontend container
                                                        -> backend:8000
Compose network: frontend, backend, worker, db
API, worker, and one-shot migration command use the same backend image digest.
```

Observed implementation requirements:

- `.dockerignore` currently excludes everything except `backend/`. Introduce separate Dockerfile-specific
  ignore rules and narrow COPY instructions; exclude env files, backups, credentials, and auth storage.
- Add a multi-stage `Dockerfile.frontend`, using Node 22, the locked pnpm version, and `pnpm build`
  (`next build --webpack` today). Enable standalone output; include `public` and `.next/static`.
  Run the runtime image as nonroot, listening on the container interface.
- Keep host nginx/TLS initially. Publish the frontend port on loopback only; keep backend and DB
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
- API and worker start scripts currently run `db_upgrade`; both also enforce an exact schema head.
  API startup seeds data and launches background work. All must be accounted for before automation.
- Existing CI is PR-only. Release CI must validate the exact merged `main` commit as well.
- Abdul and the backend owner review their areas. Existing CODEOWNERS covers `.github/` but not
  `operations/`; add explicit operations ownership as implementation work.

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

**Existing rollback blocker:** both API and worker call `check_schema_at_head()` in `backend/db_schema.py`.
It refuses any DB revision different from the image's own head. Therefore a schema-compatible old image
still cannot currently restart after a migration. A backend-owner-reviewed prerequisite release must add
a narrow compatibility mechanism identifying an exact tested image/revision pair, controlled by the
trusted deployer and auditable. Keep rejection of unknown/incompatible revisions as the default; do not
globally disable the check or accept arbitrary newer heads. This support must be deployed before relying
on migration rollback. If the actual previous image cannot start on the target schema, hold that release.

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

1. Acquire an exclusive deployment lock. Read the last successful release and current database revision.
   Refuse another run if an earlier deployment has unresolved migration or recovery state.
2. Accept the ready `main` release from the workflow. Verify trusted manifests, immutable artifact identities, and required
   checks for every intervening release. Missing, failed, or bypassed checks hold deployment.
3. Pull both image digests and run API/worker configuration validation against staged server configuration.
   A standalone validation command is implementation work, not an assumed existing script. Check disk capacity
   for current, candidate, rollback artifacts, backup, and scratch restore.
4. Verify migration eligibility and the tested live-revision/rollback-image pair. Persist a deployment
   journal with old/candidate image pairs, configuration versions, database revision, and each completed step.
5. Enter maintenance mode and stop/drain the worker and API. For pending migrations, complete the backup
   procedure above, then run the explicit migration command once with the candidate image.
6. Confirm that the database reached the manifest's expected revision. Activate candidate configuration
   and start candidate frontend/API and a paused worker using the selected image digests.
7. Before reopening writes, verify frontend and API behavior through nginx using restricted deployment
   probes, static assets, session/origin behavior, the API's expected commit, database revision, and exactly
   one healthy worker. The worker must remain paused from processing business jobs until validation completes.
   Account for API startup seeds and background tasks; they must not launch uncontrolled business work.
8. Reopen traffic and worker processing. Verify public health, write the successful release to
   `DEPLOYED_COMMIT`, and send a success alert. Retain current and previous artifacts; prune older artifacts
   only after success. Preserve the migration journal and backup according to retention policy.

Maintenance mode at nginx, worker/background pausing, and deployment probes are implementation work,
not assumed existing features. Prevent writes from direct callers and external writers as well as browser
traffic, and drain in-flight requests/jobs. Persist maintenance state across restart. The deployer must
reconcile safely after SSH loss, runner cancellation, or host reboot, without blindly replaying a migration.
Routine deployments can have downtime; this plan does not promise zero-downtime migration.

## Failure and recovery behavior

| Failure | Automated response | Human action |
|---|---|---|
| Before production changes | Hold candidate and alert; leave current release serving | Resolve failed checks or configuration |
| Backup fails before migration | Confirm unchanged DB, resume previous services, alert | Repair backup/verification failure |
| Migration fails and a complete transaction rollback is confirmed | Verify original revision and integrity, resume previous services, alert | Investigate migration |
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

### Implementation tracker

Last updated: **2026-12-02**. Implementation status: **T01 implemented and locally verified; review/merge pending**.
Branch: `chore/frontend-docker`. Review: [draft PR #178](https://github.com/AbdulMuqtadir916/BenchQ/pull/178).
No production services or credentials changed.
Next task: **T02 — production Compose and routing**, waiting for T01 review/merge under the no-stacked-PR rule.

This is the progress record for this plan. Use `[ ]` for unfinished work and `[x]` only when the
task's exit criteria and applicable checks pass. Record implementation, validation, and deployment
separately: a local implementation does not mean a PR merged or production changed. Never record
secret values, production personal data, or sensitive command output in completion evidence.

After finishing a task, update its checkbox and evidence row, update the next-task pointer, and begin
the next unblocked task without another routine confirmation. Follow the dependencies below and the
repository's no-stacked-PR rule. If approval, credentials, server access, or an external merge is required,
record the exact blocker and continue independent authorized work where available; do not bypass the
gate or mark blocked work complete. Update this tracker during implementation, including before handoff.

| ID | State | Evidence, result, or blocker |
|---|---|---|
| T01 | Done (implementation); review/merge pending | 2026-12-02: `Dockerfile.frontend`, frontend ignore rules, standalone config, packaging guide, and isolated smoke script. Pinned Node 22.23.4 Linux amd64 image built; Docker build checks passed with no warnings; smoke checks passed for nonroot, static/public assets, health/API rewrites, and expired-session cookie forwarding. Omitted module configuration rejected as expected. Node 22 typecheck and lint passed; 129 test files / 1,073 tests passed. No real-backend login, nginx/TLS, or production rollout claimed. |
| T02 | Blocked on prerequisite merge | T01 must be reviewed/merged before its dependent PR starts (`CONTRIBUTING.md`). |
| T03–T16 | Pending | Follow the dependencies below; record individual rows as work begins |

**Repository implementation** — corresponds to the eight PR scopes below:

- [x] **T01 — Frontend Docker packaging (PR 1).** Add the multi-stage frontend Dockerfile and ignore
      rules; enable standalone output; verify static files, rewrites, server sessions, target platform,
      and secret exclusion. Record image smoke-test and applicable frontend check results.
- [ ] **T02 — Production Compose and routing (PR 2).** Configure digest-based services, private
      networking, nginx maintenance/cutover, persistent volume mapping, and operations ownership.
      Validate Compose using dummy configuration without printing secrets; keep dev setup working.
      Depends on T01 being merged.
- [ ] **T03 — Schema compatibility prerequisite (PR 3).** Implement the exact tested image/revision
      compatibility mechanism in API and worker; retain unknown-schema rejection. Record focused
      integration test results and backend-owner review. Depends on T02 being merged.
- [ ] **T04 — Backend deployment controls (PR 4).** Add configuration/readiness checks, build identity,
      and worker/background controls; verify validation cannot launch business work. Depends on T03
      being merged.
- [ ] **T05 — Build/publish workflow and release manifest (PR 5).** Check exact merged SHA; build,
      smoke-test, and publish both images with baseline compatibility evidence. Verify manifest identity,
      digests, permissions, ordering, and failure gates. Keep automatic deployment disabled. Depends on
      T04 being merged.
- [ ] **T06 — Deployer, configuration delivery, backups, and recovery (PR 6).** Implement locking,
      durable state, secure runtime configuration, backup verification, deployment/rollback, and independent
      alerts. Record isolated failure-drill results. Depends on T05 being merged.
- [ ] **T07 — Transfer migration ownership (PR 7).** Remove production startup upgrades while retaining
      validation and a documented local migration path. Coordinate activation with the installed, tested
      deployer in T10; merging code alone is not production activation. Depends on T06 being merged.
- [ ] **T08 — Connect deployment and configuration-refresh jobs (PR 8).** Wire trusted jobs to the server
      helper; test configuration refresh and stale/concurrent workflow handling. Retain the disable gate
      until acceptance. Depends on T07 being merged.

**Infrastructure and rollout** — preparatory work may proceed alongside independent repository work:

- [ ] **T09 — Inventory production and record owners.** Capture platform, deployed image/schema,
      nginx/systemd paths, volume names, storage/auth needs, resource capacity, AWS expiry/credits,
      incident responder, and escalation path using read-only checks.
- [ ] **T10 — Prepare access, storage, and disabled deployer.** Configure GitHub variables/secrets, GHCR
      pull access, verified deployment connection, restricted helper, off-instance backups/retention,
      and alerts. Install the reviewed deployer and initialize trusted state with automation disabled.
      Depends on T06 and T09; requires the infrastructure access/approvals described in this plan.
- [ ] **T11 — Complete isolated recovery rehearsals and budgets.** Exercise migration success/failure,
      partial state, rollback, backup/upload/verification failure, actual restore, interruption/reboot,
      rapid/stale/concurrent workflows, secret handling/rotation, and alerting. Record measured downtime,
      resources, and recovery limits. Depends on T03–T06 and production-like setup; T08's workflow wiring
      must also be exercised before declaring this task complete.
- [ ] **T12 — Controlled frontend Docker cutover.** Verify a pre-cutover backup, preserve volumes and
      public routing, retire the systemd frontend with a rehearsed fallback, and ensure only one business
      worker runs. Keep schema unchanged where possible. Depends on T01–T06 and T09–T11.
- [ ] **T13 — Activate compatibility and deployer-owned migrations.** Deploy compatibility support before
      relying on old-image rollback; activate startup-upgrade removal only with a working installed
      migration command. Verify the actual production baseline and journal. Depends on T07 and T10–T12.
- [ ] **T14 — Close every acceptance check below.** Attach results/reviews, confirm budgets and emergency
      disable, and resolve all blockers. Depends on T08 and T11–T13. Do not check production automation
      success in advance; use a controlled acceptance run while general triggering remains disabled.
- [ ] **T15 — Enable immediate automatic deployment.** Remove the disable gate after T14; verify an
      approved normal release and a compatible migration release deploy after CI, with no timer or
      recurring manual command. Record production results and alert receipt.
- [ ] **T16 — Verify operation and hand off.** Complete post-release observation, confirm retention and
      restart behavior, record active digests/configuration/schema without secrets, and document incident
      ownership and remaining maintenance work. Depends on T15. Mark the implementation complete only
      after this task and every acceptance check pass.

For each implementation task, add a separate evidence row with its files/PR, test result, reviewer/merge
state where required, completion date, and next task. Use `In progress`, `Blocked`, or `Done` as work
advances. Split large tasks into numbered subtasks without losing the parent's exit criteria. Planning
and tracker creation do not count as implementation completion. T01's checkbox records local implementation
and packaging verification only; required review/merge and later real-backend acceptance remain separate.

Implement in small PRs from merged `main`, one concern per PR, without stacked open PRs. Split a row
further if needed; merge prerequisites before dependent work. Backend owners approve backend changes.

| Order | Scope and proposed files | Exit criteria |
|---|---|---|
| 1 | Frontend packaging: `Dockerfile.frontend`, Dockerfile-specific ignore rules, `next.config.ts` | Standalone image works with static assets, rewrites, and server-side sessions; secrets excluded |
| 2 | Production runtime: `operations/compose.production.yml`, nginx maintenance/cutover config, operations CODEOWNERS | Digest-based services, production settings, private networking, persistent storage preserved; dev Compose unaffected |
| 3 | Schema compatibility prerequisite: `backend/db_schema.py`, API/worker call sites, focused integration tests | Exact tested rollback pair can start; unknown/incompatible schema still refused; bootstrap release rehearsed |
| 4 | Backend deployment controls: configuration validation, commit-aware readiness, worker/background pause controls | Validation cannot launch business jobs; health and pause/resume behavior pass checks |
| 5 | Build/publish workflow and manifest contract: `.github/workflows/release.yml`, shared CI definitions where appropriate | Exact merged SHA checked; both images smoke-tested/published; production-baseline evidence captured; deploy disabled |
| 6 | Deployer and recovery: `operations/deploy.sh`, backup/restore-verification helpers, `operations/alert.sh`, runtime delivery helper | Journal/locking, preflight, config delivery, backup, deploy, rollback, and independent alerts pass isolated drills |
| 7 | Transfer migration ownership: backend start scripts and local setup docs/config where needed | Installed deployer is sole production migration owner; startup validation retained; local migration path documented |
| 8 | Wire trusted deployment and configuration-refresh jobs to the installed deployer | Automatic deploy remains disabled until server setup, controlled cutover, and acceptance below complete |

Use existing `backend/scripts/db_upgrade.py` as the starting explicit migration command. Never assume
a failed migration can simply be rerun. No DB model change is required just to implement this plan.

Server setup and activation:

1. Inventory actual CPU/platform, nginx/systemd paths, Compose project/volume names, live DB revision,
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
- [ ] Production-like nginx/TLS verifies static assets, API paths, origin checks, proxy headers, secure
      cookies, sign-in, and server-side authenticated requests.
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
