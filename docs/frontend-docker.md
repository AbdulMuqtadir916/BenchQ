# Frontend Docker packaging

This is the frontend packaging step (T01) of the [revised CI/CD plan](ci-cd-automation-alternative.md).
It does not change the running production services or add a deployment workflow.

## Build

From the repository root, with Docker running:

```sh
docker build --platform linux/amd64 \
  --file Dockerfile.frontend \
  --build-arg BACKEND_URL=http://backend:8000 \
  --build-arg NEXT_PUBLIC_LIVE_MODULES=applications,inbox \
  --tag benchq-frontend:local .
```

The example module list comes from the deployment plan; confirm the approved production list during
setup. `NEXT_PUBLIC_LIVE_MODULES` must be explicitly supplied; pass an empty value intentionally if no
optional modules should be live. The build fails if it is omitted. The session and other always-live
modules do not use this switch.

Nonsecret build inputs:

| Input | Default | Purpose |
|---|---|---|
| `BACKEND_URL` | `http://backend:8000` | Compiled API/health rewrite destination |
| `NEXT_PUBLIC_LIVE_MODULES` | Required | Optional adapters connected to backend |
| `NEXT_PUBLIC_MOCK_DELAY_MS` | `60` | Delay for remaining mock modules |
| `NEXT_PUBLIC_SHOW_DEV_ROUTES` | `false` | Keep dev routes unavailable by default |

These values are build inputs. Changing the container environment cannot change settings already
compiled into the browser bundle or rewrite configuration. Supply the same `BACKEND_URL` at runtime
for server-side authenticated requests, especially when overriding its default.

The Node 22 base image and Dockerfile frontend are pinned by digest. Update the Node tag and digest
together after review and rebuild/retest. `NODE_IMAGE` is an explicit override for testing a replacement
base; production CI must use the reviewed default. pnpm is selected from `package.json` and installs
using the frozen lockfile.

## Runtime

The final image runs standalone `server.js` as the unprivileged `node` user. It includes `public` and
`.next/static`; no dependency installation is needed on the production host. Port is `3000`, listening
on `0.0.0.0` inside the container. Keep the writable Next.js cache available to the runtime user.

On the production Compose network the API service must be reachable as `backend:8000`. Host nginx
will forward to the loopback-published frontend port when T02 is implemented. Docker cutover and real
nginx/TLS/session acceptance remain later tasks; this Dockerfile does not stop the existing systemd service.

`Dockerfile.frontend.dockerignore` overrides the root backend-specific ignore rules only for this
Dockerfile. Its allowlist sends frontend source, assets, package manifests, and necessary build config.
Neither local `.env` files nor backend secrets belong in build arguments, image layers, or the runtime
image. Deliver backend secrets to backend containers during deployment, as described in the plan.

## Packaging smoke check

After building:

```sh
node scripts/qa/frontend-docker/smoke.mjs benchq-frontend:local
```

The check uses a unique Docker network, the image's Node runtime for a synthetic rejecting backend,
and a random loopback frontend port. It checks Linux amd64, nonroot runtime, health/API rewrites,
sign-in HTML, built static and public assets, signed-out redirects, and expired-session cookie
forwarding from the server to the backend. It checks known local-only directories/env files are absent
and cleans up its own containers/network even on failure. It does not start or access a database.

This is a packaging check. Real successful sign-in, production cookie/origin rules, roles/tenancy, and
nginx/TLS checks require the production-like runtime setup and remain acceptance work for T02 and rollout.
Normal frontend validation still applies: `pnpm typecheck`, `pnpm lint`, and `pnpm test` on Node 22.
