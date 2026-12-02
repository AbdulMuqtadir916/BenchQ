// Packaging integration check: isolated Docker network, synthetic backend, no real DB or credentials.
// Usage: node scripts/qa/frontend-docker/smoke.mjs benchq-frontend:t01
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const image = process.argv[2] ?? "benchq-frontend:t01";
const suffix = `${process.pid}-${Date.now()}`;
const network = `benchq-packaging-${suffix}`;
const frontend = `${network}-frontend`;
const backend = `${network}-backend`;
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// A rejecting session endpoint proves that the server reaches the backend and forwards its cookie.
// It does not replace real-backend sign-in/RBAC acceptance checks during production-runtime setup.
const fixture = `
  const http = require('node:http');
  let serverSessionChecks = 0;
  http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/health') return res.end(JSON.stringify({ packaging: true }));
    if (req.url === '/api/auth/me') {
      if (req.headers.cookie === 'bq_session=packaging-smoke') serverSessionChecks++;
      res.statusCode = 401;
      return res.end(JSON.stringify({ code: 'UNAUTHENTICATED', message: 'Sign in to continue.' }));
    }
    if (req.url === '/api/packaging-probe') return res.end(JSON.stringify({ proxy: true }));
    if (req.url === '/checks') return res.end(JSON.stringify({ serverSessionChecks }));
    res.statusCode = 404;
    res.end('{}');
  }).listen(8000, '0.0.0.0');
`;

let networkCreated = false;
try {
  const metadata = JSON.parse(docker("image", "inspect", image))[0];
  assert.equal(metadata.Os, "linux");
  assert.equal(metadata.Architecture, "amd64");
  assert.equal(metadata.Config.User, "node");
  assert(!metadata.Config.Env.some((entry) => /^(DATABASE_URL|.*API_KEY|.*PASSWORD)=/.test(entry)));
  docker("network", "create", network);
  networkCreated = true;
  docker("run", "--detach", "--platform", "linux/amd64", "--name", backend,
    "--network", network, "--network-alias", "backend", "--entrypoint", "node", image, "-e", fixture);
  docker("run", "--detach", "--platform", "linux/amd64", "--name", frontend,
    "--network", network, "--publish", "127.0.0.1::3000", image);
  const publishedPort = docker("port", frontend, "3000/tcp").split(":").at(-1);
  const origin = `http://127.0.0.1:${publishedPort}`;
  const request = (path, options = {}) => fetch(`${origin}${path}`, {
    ...options, redirect: "manual", signal: AbortSignal.timeout(10_000),
  });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await request("/health");
      if (response.ok && (await response.json()).packaging === true) { ready = true; break; }
    } catch { /* Container startup and DNS may still be settling. */ }
    await delay(1000);
  }
  assert(ready, "Frontend did not become ready or its baked backend rewrite is incorrect");
  assert.deepEqual(await (await request("/api/packaging-probe")).json(), { proxy: true });
  const signIn = await request("/sign-in");
  assert.equal(signIn.status, 200);
  const html = await signIn.text();
  assert.equal(signIn.headers.get("x-powered-by"), null);
  assert.equal(signIn.headers.get("x-content-type-options"), "nosniff");
  assert.equal(signIn.headers.get("x-frame-options"), "DENY");
  const policy = signIn.headers.get("content-security-policy");
  const nonce = policy?.match(/'nonce-([^']+)'/)?.[1];
  assert(nonce, "Packaged sign-in page must retain its nonce CSP");
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)];
  assert(scripts.length > 0);
  for (const [, attributes] of scripts) {
    if (/\btype="application\/(ld\+)?json"/i.test(attributes)) continue;
    assert.equal(attributes.match(/\bnonce="([^"]*)"/)?.[1], nonce);
  }
  const nextPolicy = (await request("/sign-in")).headers.get("content-security-policy");
  const nextNonce = nextPolicy?.match(/'nonce-([^']+)'/)?.[1];
  assert(nextNonce, "Every packaged sign-in response must carry a CSP nonce");
  assert.notEqual(nextNonce, nonce);
  const asset = html.match(/(?:src|href)="([^"?]*\/_next\/static\/[^"?]+)(?:\?[^"]*)?"/);
  assert(asset, "Sign-in HTML must reference a packaged static asset");
  assert.equal((await request(asset[1])).status, 200);
  assert.equal((await request("/logo-mark.png")).status, 200);
  const signedOut = await request("/admin");
  assert([303, 307, 308].includes(signedOut.status));
  assert(new URL(signedOut.headers.get("location"), origin).pathname === "/sign-in");
  const expired = await request("/admin", { headers: { cookie: "bq_session=packaging-smoke" } });
  assert([303, 307, 308].includes(expired.status));
  assert(new URL(expired.headers.get("location"), origin).pathname === "/sign-in");
  const checked = JSON.parse(docker("exec", backend, "node", "-e",
    "fetch('http://127.0.0.1:8000/checks').then(r=>r.text()).then(t=>process.stdout.write(t))"));
  assert(checked.serverSessionChecks > 0, "Server-side session check must forward the cookie to backend");
  docker("exec", frontend, "node", "-e", `
    const fs = require('node:fs');
    for (const path of ['/app/backend', '/app/.git', '/app/.env', '/app/.env.local', '/app/backups']) {
      if (fs.existsSync(path)) process.exit(1);
    }
    if (process.getuid() === 0) process.exit(1);
  `);
  console.log("PASS: linux/amd64, nonroot runtime, health/API rewrites, sign-in/static assets, security headers/CSP nonces, cookie forwarding, and excluded local files.");
} finally {
  for (const name of [frontend, backend]) {
    try { docker("rm", "--force", name); } catch { /* Only remove this run's isolated resources. */ }
  }
  if (networkCreated) docker("network", "rm", network);
}
