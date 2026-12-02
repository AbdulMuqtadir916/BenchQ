// Packaged-backend check: fresh isolated Postgres, no source mounts, no production secrets.
// Usage: node scripts/qa/backend-docker/smoke.mjs IMAGE linux/amd64
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const image = process.argv[2] ?? "benchq-backend:ci";
const platform = process.argv[3] ?? "linux/amd64";
const prefix = "benchq-image-" + process.pid + "-" + Date.now();
const network = prefix;
const database = prefix + "-db";
const api = prefix + "-api";
const worker = prefix + "-worker";
let networkCreated = false;
function docker(args, input) {
  try {
    return execFileSync("docker", args, {
      encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"], timeout: 180_000,
    }).trim();
  } catch (error) {
    // Docker's exception includes argv/env values. Never print it or fixture credentials.
    throw new Error("Docker " + args[0] + " failed (exit " + (error.status ?? "unknown") + ")");
  }
}
async function waitFor(check, label) {
  for (let attempt = 0; attempt < 45; attempt++) {
    try { if (await check()) return; } catch { /* startup/configuration may still be settling */ }
    await delay(1000);
  }
  throw new Error(label + " did not become ready");
}
function remove(name) {
  try { docker(["rm", "--force", "--volumes", name]); } catch { /* Only this run's isolated resources. */ }
}
const key = randomBytes(32).toString("base64url") + "=";
const databasePassword = randomBytes(16).toString("hex");
const common = [
  "--platform", platform, "--network", network,
  "--env", "BENCHQ_ENV=development",
  "--env", "DATABASE_URL=postgresql://image_check:" + databasePassword + "@db:5432/benchq_image_test",
  "--env", "BENCHQ_MIGRATION_OWNER=deployer",
  "--env", "AI_SETTINGS_ENCRYPTION_KEY=" + key,
  "--env", "CANDIDATE_GMAIL_ENABLED=false",
  "--env", "MATCH_PASS_ON_START=false",
  "--env", "ALLOWED_ORIGINS=http://localhost:3000",
];
// Production validation semantics, with synthetic settings and this isolated DB only.
const productionValidation = [
  "--env", "BENCHQ_ENV=production", "--env", "ALLOWED_ORIGINS=https://app.example.test",
  "--env", "PASSWORD_RESET_BASE_URL=https://app.example.test",
  "--env", "SESSION_COOKIE_SECURE=true", "--env", "TRUSTED_PROXY_HOPS=1",
];
function snapshot() {
  const dump = docker(["exec", database, "pg_dump", "-U", "image_check", "-d", "benchq_image_test",
    "--data-only", "--no-owner", "--no-privileges"]);
  // New PostgreSQL clients generate random psql restrict guards; they are not database content.
  const data = dump.split("\n").filter(line => !/^\\(?:un)?restrict\b/.test(line)).join("\n");
  return createHash("sha256").update(data).digest("hex");
}
function startApi(validating) {
  docker(["run", "--detach", "--name", api, ...common,
    ...(validating ? productionValidation : []),
    "--env", "BENCHQ_VALIDATION_MODE=" + validating, "--publish", "127.0.0.1::8000", image]);
  const port = docker(["port", api, "8000/tcp"]).split(":").at(-1);
  const origin = "http://127.0.0.1:" + port;
  return (path, options = {}) => fetch(origin + path, {
    ...options, redirect: "manual", signal: AbortSignal.timeout(10_000),
  });
}
try {
  const metadata = JSON.parse(docker(["image", "inspect", image]))[0];
  assert.equal(metadata.Os + "/" + metadata.Architecture, platform);
  const commit = metadata.Config.Labels?.["org.opencontainers.image.revision"];
  assert(/^[0-9a-f]{40}$/.test(commit ?? ""), "Build image with BUILD_SHA set to the checked commit");
  assert(!metadata.Config.Env.some(entry => /^(DATABASE_URL|.*API_KEY|.*PASSWORD|.*ENCRYPTION_KEY)=/.test(entry)));
  docker(["network", "create", network]);
  networkCreated = true;
  docker(["run", "--detach", "--name", database, "--platform", platform, "--network", network,
    "--network-alias", "db", "--tmpfs", "/var/lib/postgresql/data:rw,size=512m",
    "--env", "POSTGRES_USER=image_check", "--env", "POSTGRES_DB=benchq_image_test",
    "--env", "POSTGRES_PASSWORD=" + databasePassword, "postgres:16-alpine"]);
  await waitFor(() => docker(["exec", database, "pg_isready", "-h", "127.0.0.1", "-U", "image_check", "-d", "benchq_image_test"]).includes("accepting"), "Isolated database");
  docker(["run", "--rm", ...common, image, "python", "-m", "backend.scripts.db_upgrade"]);
  // Hosted test runners are nonroot; exercise root-owned proof acceptance inside the actual image too.
  // Use the standard pytest entry point and its _test DB guard, never an app-importing wrapper.
  // Pytest intentionally truncates migration-seeded tables. Keep that state out of the functional smoke DB.
  docker(["exec", database, "createdb", "-U", "image_check", "benchq_deployment_test"]);
  const isolatedTestUrl = "postgresql://image_check:" + databasePassword + "@db:5432/benchq_deployment_test";
  const deploymentTests = docker(["run", "--rm", ...common, "--env", "TEST_DATABASE_URL=" + isolatedTestUrl,
    image, "python", "-m", "pytest", "backend/tests/test_deployment_controls.py", "-q",
    "-o", "asyncio_mode=auto", "-p", "no:cacheprovider"]);
  assert(/\d+ passed/.test(deploymentTests), "Packaged deployment checks did not pass");
  const before = snapshot();

  let request = startApi(true);
  docker(["run", "--detach", "--name", worker, ...common, "--env", "BENCHQ_VALIDATION_MODE=true",
    ...productionValidation,
    image, "sh", "backend/scripts/start_worker.sh"]);
  await waitFor(async () => {
    const response = await request("/health");
    if (!response.ok) return false;
    const health = await response.json();
    return health.commit === commit && health.mode === "validation";
  }, "Validation API");
  await waitFor(() => docker(["exec", worker, "python", "-m", "backend.scripts.check_ready", "--role", "worker"]).includes("worker ready"), "Paused worker");
  docker(["exec", api, "python", "-m", "backend.scripts.check_ready", "--role", "api"]);
  assert.equal((await request("/api/auth/me")).status, 503);
  assert.equal((await request("/api/auth/sign-in", { method: "POST" })).status, 503);
  assert.equal(snapshot(), before, "Validation API/worker changed isolated database content");

  docker(["exec", api, "python", "-c", [
    "from pathlib import Path",
    "assert not list(Path('/app/backend').rglob('.env*'))",
    "assert not Path('/app/backend/.linkedin_api').exists()",
    "assert not Path('/app/.git').exists()",
    "assert not Path('/app/src').exists()",
  ].join("; ")]);
  assert((JSON.parse(docker(["inspect", api]))[0].Mounts ?? []).length === 0,
    "Backend check must run the image without source/configuration mounts");
  remove(api);
  remove(worker);

  // Functional tests run only on this disposable database, never on production in validation mode.
  const password = randomBytes(20).toString("hex");
  docker(["run", "--rm", "--interactive", ...common, image, "python", "-m",
    "backend.scripts.create_platform_admin", "--email", "image-check@example.test",
    "--name", "Image check", "--password-stdin"], password + "\n");
  request = startApi(false);
  await waitFor(async () => {
    const response = await request("/health");
    if (!response.ok) return false;
    const health = await response.json();
    return health.commit === commit && health.mode === "serving";
  }, "Normal API");
  assert.equal((await request("/api/auth/me")).status, 401);
  const signedIn = await request("/api/auth/sign-in", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ email: "image-check@example.test", password }),
  });
  assert.equal(signedIn.status, 200, "Synthetic sign-in failed");
  const principal = (await signedIn.json()).principal;
  assert(principal?.kind === "platform", "Synthetic principal was not returned");
  const cookie = signedIn.headers.getSetCookie().find(value => value.startsWith("bq_session="));
  assert(cookie && /httponly/i.test(cookie), "Expected an HttpOnly session cookie");
  const cookieHeader = cookie.split(";")[0];
  const me = await request("/api/auth/me", { headers: { cookie: cookieHeader } });
  assert.equal(me.status, 200, "Authenticated API request failed");
  assert((await me.json()).principal?.user_id === principal.user_id, "Session principal mismatch");
  assert.equal((await request("/api/auth/sign-out", {
    method: "POST", headers: { cookie: cookieHeader, origin: "http://localhost:3000" },
  })).status, 204);
  assert.equal((await request("/api/auth/me", { headers: { cookie: cookieHeader } })).status, 401);
  console.log("PASS: packaged " + platform + " backend at " + commit +
    "; root-owned deployment checks; read-only validation/paused worker; isolated sign-in, session API, and sign-out.");
} finally {
  remove(api);
  remove(worker);
  remove(database);
  if (networkCreated) docker(["network", "rm", network]);
}
