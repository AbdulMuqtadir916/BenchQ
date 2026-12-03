# CI/CD implementation steps

Goal: when a PR merges to `main`, the change reaches production without a manual redeploy.

Rule for this plan: **keep the services that run today.** Nothing moves into a new runtime.

| Part | Today | After CI/CD |
|---|---|---|
| Frontend | systemd `benchq-frontend`, Node 22, built on the server, nginx in front on 443 | **same**: systemd, Node, nginx. Only the build moves to GitHub; the server receives a ready build |
| Backend API, worker, Postgres | Docker Compose on the server (`benchq-backend:<sha>`) | **same**: Docker Compose. The backend image is built by GitHub and pulled instead of built on the server |
| Deploy | by hand, every merge | a systemd timer on the server at 4 PM IST on staffed weekdays |

How it works: GitHub Actions builds and smoke-tests the backend image and the frontend build, publishes them, and
writes a release manifest. The server timer reads the manifests, checks they are safe, and switches over. Releases with
database migrations stay manual at first. Abdul approves the design and reviews the PRs.

The current AWS free plan and the t3.small are enough: builds leave the server, which also removes the heavy
frontend build that ran on 2 GB of RAM. A bigger instance is revisited only if the running app needs more memory.

## Risks flagged (read before starting)

1. **Frontend is not moved to Docker.** A container changes how `BACKEND_URL`, nginx, ports and env files work, and
   can break a running app. The frontend stays under systemd.
2. **The build bakes in settings.** `BACKEND_URL` and every `NEXT_PUBLIC_*` value are fixed at build time (`next.config.ts`
   rewrites). GitHub must build with the same values as the server's `.env.local` (`BACKEND_URL=http://127.0.0.1:8000`,
   `NEXT_PUBLIC_LIVE_MODULES=applications,inbox`, and the rest). A wrong value breaks every `/api` call. Keep the values
   in the workflow as plain variables (they are not secrets).
3. **CI machine must match the server**: Linux x86 and Node 22, same as the t3.small. The server still runs
   `pnpm install --frozen-lockfile --prod` so native packages are installed for the server itself.
4. **Frontend bundle is a GitHub Release asset.** The repo is public, so the server can download it without a token.
   It contains the built site and no secrets. Abdul confirms this is acceptable (alternative: a token on the server).
5. **Migrations**: the old backend image cannot start after a migration. So releases with migrations are never
   automatic and cannot be rolled back by image; the old image is kept only for releases without migrations.
6. **systemd unit change**: `benchq-frontend` must point at a `current` folder (a symlink) instead of a fixed folder.
   That is a server change; it is done by you, with my commands, one at a time.
7. **Free plan**: AWS suspends free-plan resources when credits run out or the six months end. Note the date below.

## The two PRs

### PR 1: CI/CD files (no change to how the app behaves)

Abdul reviews it through CODEOWNERS (`.github/`, deploy files).

| File | What it holds |
|---|---|
| `.github/workflows/release.yml` | runs only on pushes to `main`; minimal permissions; actions pinned to commit SHAs. Builds the backend image (existing `Dockerfile.backend`); builds the frontend with `next build --webpack` using the production `BACKEND_URL` and `NEXT_PUBLIC_*`; smoke test; pushes the image to GHCR; attaches the frontend bundle and the release manifest to a GitHub Release |
| `operations/compose.production.yml` | db, backend, worker as today; backend and worker use the GHCR image by digest instead of `build:` |
| `operations/deploy.sh` | the server-side deploy script (steps 10-17 below) |
| `operations/benchq-deploy.service` and `.timer` | systemd units; timer fires 4 PM IST on staffed weekdays |
| `operations/alert.sh` | sends alerts from the server so they work when the app is down |
| `docs/ci-cd-implementation-steps.md` | this file |

### PR 2: backend changes (the backend owner approves; merge after the first manual release is rehearsed)

| File | Change |
|---|---|
| `backend/scripts/start.sh` and `start_worker.sh` | remove `db_upgrade`, keep `check_config`; the deployer owns migrations |
| explicit migration command | one command that the deployer and the manual migration release run |
| `backend/main.py` (`/health`) | add the build's commit SHA, set at image build time |

Merge order: PR 1 first (only builds and publishes; the timer is not enabled, so production does not change).
PR 2 after the first manual release, because the deploy script must run migrations explicitly before the start scripts
stop doing it.

## Steps

### A. Decisions (Abdul)
1. Record in this file: public or authenticated GHCR pull for the backend image, whether the frontend bundle as a
   public Release asset is acceptable, who owns deployments, where alerts go, and the 4 PM IST slot and weekend rule.

### B. Prepare AWS and GitHub (run by you)
2. Set GHCR access for `benchq-backend` as decided in step 1. Public: make the package public after its first publish
   (this cannot be undone). Authenticated pull: create a read-only token and save it on the server, root-only.
3. Disk and backups:
   - 3a. Work out the space needed for the current backend image, the incoming image, the previous release's image,
     two frontend builds and one backup. Resize the volume only if it does not fit and the account allows it.
   - 3b. Take a PostgreSQL dump and copy it off the instance before the first manual release.
   - 3c. Set up the snapshot policy (DLM) as its own task, not a CI/CD blocker.
4. Create the alert channel (for example a Telegram bot). Store its token and chat id as root-only server files.
5. Prepare the server frontend layout: `releases/<commit>/` folders, a `current` symlink, `.env.local` kept outside the
   releases and linked in. Point the `benchq-frontend` unit at `current`. Done by you, one command at a time.

### C. Repo changes
6. Open PR 1 (above).
7. Open PR 2 (above) after the first manual release.

### D. What the deploy script does (`operations/deploy.sh`)
10. Read the manifests from `DEPLOYED_COMMIT` up to the candidate. Hold the release if any check is failed, missing
    or bypassed.
11. Hold the release if any migration is pending against the live DB revision.
12. Pull the new backend image by digest. Download the frontend bundle into a new `releases/<commit>/` folder and run
    `pnpm install --frozen-lockfile --prod` there.
13. Run `check_config --role api` and `--role worker` with the new backend image and the server's real env file.
14. Stop the old worker, then start the new API and worker with Compose. Switch `current` to the new frontend folder and
    restart `benchq-frontend`.
15. Check the public frontend, the public API, the live `/health` commit, and that exactly one worker is running.
16. Write the new commit to `DEPLOYED_COMMIT`, send a success alert, keep the current and previous releases (image and
    frontend folder) and prune older ones.
17. On any failed step, switch back to the previous image and the previous `current` folder, and alert (releases
    without migrations).

### E. Install and enable
18. Copy `operations/` to the server and install the service and timer.
19. Note the credit balance and expiry date of the AWS free plan here: ______. Do the first release manually with the
    script. Then run the frontend, API and worker together on the t3.small and record the memory use here: ______.
20. Rehearse an image and frontend rollback, and a DB restore from the pg_dump onto a scratch database.
21. Enable the timer.

### F. Migration releases (manual)
22. Test the upgrade from the production revision. Stop the API and worker. Take a backup. Run the explicit
    migration with the new image. Deploy. If it breaks, fix forward or restore the backup.

## Who does what

| You | Claude |
|---|---|
| Decisions with Abdul, AWS login, GHCR setting, alert token, server secrets and the systemd change | Writes the files for PR 1 and PR 2 |
| Review and merge PRs with Abdul's approval | Gives the server commands one at a time and reads the output |
| Runs the server commands (open SSH for the session) | Never changes AWS or the server without asking |
