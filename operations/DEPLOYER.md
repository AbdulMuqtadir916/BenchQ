# Automatic releases: setup, behaviour, and recovery

PR 2 of the [CI/CD plan](../docs/ci-cd-automation-alternative.md). Merging it changes nothing: the release
workflow does nothing until the switches below are set. Read [README.md](README.md) first for the production
Compose file, maintenance include and compatibility record.

## What happens to a merge

| Step | Where | What stops it |
|---|---|---|
| Run every CI check on the merged commit | `release.yml` → `ci.yml` | Any failing check |
| Build, smoke-test and push both images | GitHub runner → GHCR | Failed build or smoke test; `NEXT_PUBLIC_LIVE_MODULES` unset |
| Read what production runs | SSM `BenchQ-Status` | Unreachable server |
| Test against production's schema | `release/compatibility.py` | An unreviewed or unchecked migration; an image that cannot sign in or work with the business data |
| Store the runtime configuration | SSM Parameter Store | A required setting missing |
| Write and upload the manifest | S3 `releases/` | |
| Deploy | SSM `BenchQ-Deploy` → `deployer/deploy.py` | See below |

The deployer holds, with the running release untouched, when: deployments are disabled; an earlier one is
unresolved; the release is older than one already tried; production differs from what was tested; the manifest
digest or the installed Compose file differs; an image, the Postgres major version, configuration, disk space or
the maintenance include fails its check.

Disk is checked before anything is pulled, on Docker's data directory, `/var/lib/containerd` and the deployer's own
directory: 3 GB, plus three times the database when there is a migration, plus 7 GB for each backend image and 1 GB
for each frontend image not yet on the server. Layers shared with the running images are not discounted. After
measuring a real release, `BENCHQ_BACKEND_IMAGE_RESERVE_GB` and `BENCHQ_FRONTEND_IMAGE_RESERVE_GB` in `static.env`
can change the two reserves.

After a release succeeds, the server keeps the serving images and the pair before it, and removes from its own disk
the older `benchq-frontend` and `benchq-backend` images it pulled. Nothing in GHCR is deleted. It never forces a
removal and never touches Postgres, volumes, other images or anything built on the server. Nothing is removed after a held, rolled-back or blocked
release; a removal that fails is mentioned in the success message.

So images from failed releases stay until the next successful one, and several of them can leave too little disk for
that release. To free space by hand, list the images, keep every one named under `images` and `previous` in
`/var/lib/benchq-deployer/state.json`, and remove the others one at a time. Do not use `docker image prune -a`: it can
take the rollback pair.

```sh
sudo docker image ls --digests --filter 'reference=ghcr.io/*/benchq-*'
sudo cat /var/lib/benchq-deployer/state.json
sudo docker image rm REPOSITORY@sha256:DIGEST
```

Once maintenance starts:

| Failure | Result |
|---|---|
| Backup, upload, download or scratch restore | Previous release restarts; no migration ran |
| Migration failed or timed out, whatever the database then shows | **Blocked**: maintenance stays on |
| Migration finished but the revision is unexpected or unreadable | **Blocked** |
| The release cannot be recorded after it started | **Blocked** |
| New release fails its checks, no migration | Previous images and configuration restart |
| New release fails its checks, after a migration | Previous images restart on the new schema with the tested record |
| The previous release cannot restart | **Blocked** |

A failed migration is never resumed automatically: it can have committed part of its work (an autocommit block)
while the revision and row counts stay the same. This is stricter than the plan's failure table.

It never runs `alembic downgrade` and never restores production. A release that reached maintenance and failed is
not replayed: fix it and release again. Every outcome is posted to Slack.

## Approving a migration

A release with a new Alembic revision is held until the same PR (or a later one) adds it to
[`release/migrations.json`](release/migrations.json), with a check script in `release/checks/`:

```json
{ "0037_example": { "backward_compatible": true, "reason": "Adds a nullable column the old code ignores.",
                    "check": "0037_example.py" } }
```

The script is run inside an image as `python - PHASE LABEL`: `seed` in the previous image before the upgrade, then
`verify` in the new image and in the previous one after it. It must read and write what the migration touches and
exit non-zero when that fails. [`checks/business.py`](release/checks/business.py) is the pattern.

Approve only expand-and-contract changes (the plan's "Migration rules"). On every release both images also start,
sign in and out, load a row from every mapped table, and read and change each other's candidates, résumés, job
postings and applications. That does **not** call the business API routes or cover other writes: the migration's
own check and the reviewer's reason cover the rest.

The deployer also refuses a manifest that does not record this repository's `main` workflow, passing CI and image
checks, the server's platform and these compatibility checks.

## One-time setup (T09–T10)

Nothing here has been done. Values in capitals (`ACCOUNT_ID`, `REGION`, `INSTANCE_ID`, `BUCKET`) are
placeholders in [`aws/`](aws/).

### AWS

1. S3 bucket in the server's region: block all public access, default encryption, versioning, and a lifecycle
   rule expiring `backups/` after the agreed retention.
2. IAM identity provider `token.actions.githubusercontent.com` (audience `sts.amazonaws.com`), and a role with
   `aws/github-role-trust.json` and `aws/github-role-policy.json`. Set the role's **maximum session duration to 3
   hours** (`aws iam update-role --role-name ROLE --max-session-duration 10800`): a deployment can outlast the
   default hour, and the workflow cannot sign in if the role allows less than it asks for.
3. Instance role: `AmazonSSMManagedInstanceCore` plus `aws/server-role-policy.json`. It cannot delete backups.
   The managed policy lets the server read any parameter in the account: keep other secrets out of it.
4. Set the instance metadata hop limit to 1, so containers cannot use the instance role:
   `aws ec2 modify-instance-metadata-options --instance-id INSTANCE_ID --http-tokens required --http-put-response-hop-limit 1`
5. Create the three SSM documents, named exactly `BenchQ-Status`, `BenchQ-Deploy`, `BenchQ-RefreshConfig`, from
   `aws/ssm-*.json` (type Command, format JSON).

No SSH port is opened for deployments and no key is stored in GitHub.

AWS cannot limit `ssm:GetCommandInvocation` to particular commands or servers, so the release role may read any
command's output in that region if it knows the command id. It is given no way to list ids. Do not run other SSM
commands that print secrets in this account and region.

### GitHub

Create the `production` environment, restricted to `main`, with no required reviewer.

- Repository variables (leave unset until the step that needs them): `BENCHQ_PUBLISH_ENABLED`,
  `BENCHQ_DEPLOY_ENABLED`, `NEXT_PUBLIC_LIVE_MODULES`, `NEXT_PUBLIC_MOCK_DELAY_MS`.
- Environment variables: `BENCHQ_AWS_ROLE_ARN`, `AWS_REGION`, `BENCHQ_INSTANCE_ID`, `BENCHQ_RELEASE_BUCKET`,
  `BENCHQ_CONFIG_PARAMETER` (`/benchq/production/backend-env`).
- Environment secrets and variables for the backend: every name in
  [`release/backend-settings.json`](release/backend-settings.json); those under `secret` are secrets, the rest
  variables. Copy them from the server's current configuration; the values replace it. A setting the server uses
  that is not listed must be added to that file and to `release.yml` first.
- `BENCHQ_ALERT_WEBHOOK` secret: the Slack incoming webhook.

The repository is public, so workflow logs are too. Secrets are masked; variables (instance id, bucket, role
ARN, allowed origins) are visible. After the first publish, confirm both GHCR packages are **private**.

### Server

1. Docker Compose 2.20 or newer, Python 3.9 or newer, AWS CLI v2, the SSM agent running.
2. `sudo docker login ghcr.io` with a token that has `read:packages` only (enter it at the prompt).
3. Copy this repository's `operations/` directory to `/opt/benchq/operations`, root-owned. Repeat whenever it
   changes: the deployer refuses a release whose Compose file differs from the installed one.
4. `/etc/benchq/runtime/static.env`, root, mode 0600: the interpolation values from [README.md](README.md)
   (all but the image, digest, env-file and mode lines), plus `BENCHQ_PUBLIC_URL`, `BENCHQ_RELEASE_BUCKET`,
   `BENCHQ_CONFIG_PARAMETER`, `AWS_REGION`, `BENCHQ_ALERT_WEBHOOK`. Quote values with single quotes.
5. Maintenance control directory and nginx include, as in README.md.
6. A boot check that alerts if a reboot left production in maintenance, unresolved or in validation mode:

```ini
# /etc/systemd/system/benchq-check.service  (enable it)
[Unit]
After=docker.service network-online.target
Wants=network-online.target
[Service]
Type=oneshot
WorkingDirectory=/opt/benchq
ExecStartPre=/bin/sleep 120
ExecStart=/usr/bin/python3 -m operations.deployer.deploy check
[Install]
WantedBy=multi-user.target
```

## Turning it on (T11–T15)

1. Set `NEXT_PUBLIC_LIVE_MODULES` (the live modules, comma separated, or `none` to keep every optional module on
   mock data) and `BENCHQ_PUBLISH_ENABLED=true`. Merges now publish images; nothing deploys. A name that is not in
   `src/lib/api/config.ts` stops the build.
2. Rehearse on a separate server or instance: a normal release, a migration, each failure above, a reboot in the
   middle, and a real restore from an S3 backup. Record how long each takes.
3. Cut production over to Compose by hand with a published pair (README.md, "Maintenance and controlled
   cutover").
4. Run the workflow's configuration step once (or put the parameter by hand), then record production on the
   server:

```sh
cd /opt/benchq && sudo python3 -m operations.deployer.deploy init --commit FULL_SHA \
  --frontend-image ghcr.io/OWNER/benchq-frontend@sha256:… --backend-image ghcr.io/OWNER/benchq-backend@sha256:… \
  --image-head 0036 --config-version 1
```

5. Set `BENCHQ_DEPLOY_ENABLED=true` only after the plan's acceptance checks pass.

## Day to day

- **Changed a secret:** Actions → Release → Run workflow → `refresh-config`.
- **Stop new deployments:** set `BENCHQ_DEPLOY_ENABLED` to `false`, or on the server
  `python3 -m operations.deployer.deploy disable`. Neither stops one already running.
- **What is running:** `python3 -m operations.deployer.deploy status`.

## When it says BLOCKED

Maintenance is on and the API and worker are stopped (check this; the message says if it could not confirm).

**A timed-out or "may still be running" migration can still commit.** Killing its container does not stop the
statement Postgres is running. Before anything else, look in `pg_stat_activity` for its session and either wait for
it to finish or end it with `pg_terminate_backend`. Only then read the revision.

1. Read `/var/lib/benchq-deployer/journal.json`: the last step, and whether a migration ran.
2. Read the database revision and compare it with `state.json`. Inspect the data.
3. Choose: a corrective migration, or restoring `s3://BUCKET/backups/RELEASE_ID/db.dump` with matching images.
   A restore loses everything written after the backup and cannot unsend mail. This is a person's decision.
4. Once production is healthy, make `state.json` describe it, run
   `python3 -m operations.deployer.deploy resolve`, and remove `/var/lib/benchq-maintenance/active`.

## Not built here

- Scheduled off-server backups. The S3 copies are taken only before a migration; the daily server dump stays local.
- Resource monitoring (memory, disk, restarts) after a release.
- Removal of old images from GHCR, or of images built on the server before the cutover (remove those by hand once the
  old setup is no longer the fallback).
- Backups of the auth volumes and LinkedIn directory.
- Expiry of old configuration: Parameter Store keeps earlier versions, rotated secrets included.
- Signed manifests: authenticity rests on only the release role being able to write `releases/` and run the documents.

## Not yet proven

Everything above is tested against a fake server, except the compatibility test (run locally with real images and
probe migrations, harmless and breaking) and the deployer's database, backup, scratch-restore and stuck-migration
commands (run against a throwaway Postgres). No AWS call, GHCR push or release workflow run has happened. Timings, disk and memory use on
production-sized data are unmeasured.
