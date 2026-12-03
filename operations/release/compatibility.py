"""Test a release against the schema production is on, using the real images and a throwaway Postgres.

    python3 -m operations.release.compatibility --status status.json --backend-image IMAGE --out evidence.json

Pending migrations must be listed in operations/release/migrations.json as reviewed backward compatible, each with a
check script in operations/release/checks/. The actual previous and candidate images then start, sign in and sign
out, read and change business data (checks/business.py) and pass those checks on the upgraded schema. Anything else
fails, which holds the release. Synthetic data only; no production secrets.
"""
from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path
import secrets
import subprocess
import sys
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from operations.deployer import manifest as manifests

APPROVALS = Path(__file__).with_name("migrations.json")
CHECKS = Path(__file__).with_name("checks")
BUSINESS = CHECKS / "business.py"
ORIGIN = "http://localhost:3000"
EMAIL = "release-check@example.test"


class Held(RuntimeError):
    pass


def docker(*args: str, stdin: str | None = None) -> str:
    result = subprocess.run(["docker", *args], input=stdin, capture_output=True, text=True, timeout=600)
    if result.returncode:
        raise Held(f"docker {args[0]} failed (exit {result.returncode})")  # output can contain fixture passwords
    return result.stdout.strip()


def migration_check(approval: dict) -> Path | None:
    """The approved migration's own check script, only from the checks directory."""
    name = str(approval.get("check", ""))
    path = CHECKS / name
    return path if name.endswith(".py") and Path(name).name == name and name != BUSINESS.name and path.is_file() else None


def unapproved(pending: list[str], approvals: dict) -> list[str]:
    return [revision for revision in pending
            if approvals.get(revision, {}).get("backward_compatible") is not True
            or not str(approvals.get(revision, {}).get("reason", "")).strip()
            or not migration_check(approvals.get(revision, {}))]


class Stack:
    """One isolated network and database, and the images run against it."""

    def __init__(self, platform: str):
        self.name = "benchq-compat-" + secrets.token_hex(4)
        self.platform = platform
        self.password = secrets.token_hex(16)
        self.key = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode()
        self.containers: list[str] = []

    def __enter__(self):
        docker("network", "create", self.name)
        self.volume = self.name + "-records"
        docker("volume", "create", self.volume)
        self.database = self._detached("db", "--network-alias", "db", "--tmpfs", "/var/lib/postgresql/data:rw,size=1g",
                                       "--env", "POSTGRES_USER=compat", "--env", "POSTGRES_DB=compat_test",
                                       "--env", f"POSTGRES_PASSWORD={self.password}", image="postgres:16-alpine")
        wait(lambda: "accepting" in docker("exec", self.database, "pg_isready", "-h", "127.0.0.1", "-U", "compat",
                                           "-d", "compat_test"), "Isolated database")
        return self

    def __exit__(self, *exc):
        for command in ([("rm", "--force", "--volumes", c) for c in self.containers]
                        + [("volume", "rm", self.volume), ("network", "rm", self.name)]):
            try:
                docker(*command)
            except Held:
                pass

    def _detached(self, suffix: str, *options: str, image: str, command: tuple = ()) -> str:
        name = f"{self.name}-{suffix}"
        self.containers.append(name)
        docker("run", "--detach", "--name", name, "--network", self.name, *options, image, *command)
        return name

    def _settings(self, record: dict | None) -> list[str]:
        values = {
            "BENCHQ_ENV": "development",
            "DATABASE_URL": f"postgresql://compat:{self.password}@db:5432/compat_test",
            "BENCHQ_MIGRATION_OWNER": "deployer",
            "AI_SETTINGS_ENCRYPTION_KEY": self.key,
            "CANDIDATE_GMAIL_ENABLED": "false",
            "MATCH_PASS_ON_START": "false",
            "ALLOWED_ORIGINS": ORIGIN,
        }
        options = []
        if record:
            values["BENCHQ_SCHEMA_COMPATIBILITY_FILE"] = "/run/benchq/record.json"
            values["BENCHQ_IMAGE_DIGEST"] = record["image_digest"]
            options = ["--volume", f"{self.volume}:/run/benchq:ro"]
        for name, value in values.items():
            options += ["--env", f"{name}={value}"]
        return ["--platform", self.platform, *options]

    def write_record(self, image: str, record: dict) -> None:
        docker("run", "--rm", "--interactive", "--platform", self.platform, "--volume", f"{self.volume}:/run/benchq",
               "--entrypoint", "sh", image, "-c", "umask 077 && cat > /run/benchq/record.json",
               stdin=json.dumps(record))

    def once(self, image: str, *command: str, record: dict | None = None, stdin: str | None = None) -> str:
        interactive = ["--interactive"] if stdin is not None else []
        return docker("run", "--rm", *interactive, "--network", self.name, *self._settings(record), image, *command,
                      stdin=stdin)

    def script(self, image: str, path: Path, phase: str, label: str, record: dict | None = None) -> None:
        """Run a check file inside an image, against the isolated database."""
        result = subprocess.run(
            ["docker", "run", "--rm", "--interactive", "--network", self.name, *self._settings(record), image,
             "python", "-", phase, label], input=path.read_text(), capture_output=True, text=True, timeout=600)
        if result.returncode:
            lines = result.stderr.strip().splitlines() or ["no output"]
            named = [line for line in lines if "Error:" in line or "Error) " in line]  # SQLAlchemy ends with a link
            last = (named or lines)[-1].replace(self.password, "***")
            raise Held(f"{path.name} {phase} failed in the {label} image: {last[:300]}")  # synthetic data only

    def serve(self, label: str, image: str, commit: str, password: str, record: dict | None = None) -> None:
        """API and worker start and are ready; a sign-in writes a session, a read uses it, sign-out ends it."""
        api = self._detached(f"{label}-api", "--publish", "127.0.0.1::8000", *self._settings(record), image=image)
        worker = self._detached(f"{label}-worker", *self._settings(record), image=image,
                                command=("sh", "backend/scripts/start_worker.sh"))
        port = docker("port", api, "8000/tcp").split(":")[-1]
        base = f"http://127.0.0.1:{port}"
        wait(lambda: call(base + "/health")[1].get("commit") == commit, f"{label} API")
        wait(lambda: docker("exec", worker, "python", "-m", "backend.scripts.check_ready", "--role", "worker"),
             f"{label} worker")
        status, _, cookie = call(base + "/api/auth/sign-in", {"email": EMAIL, "password": password})
        if status != 200 or not cookie:
            raise Held(f"{label}: sign-in failed ({status})")
        if call(base + "/api/auth/me", cookie=cookie)[0] != 200:
            raise Held(f"{label}: authenticated read failed")
        if call(base + "/api/auth/sign-out", {}, cookie=cookie)[0] != 204:
            raise Held(f"{label}: sign-out failed")
        for container in (api, worker):
            docker("rm", "--force", "--volumes", container)
            self.containers.remove(container)


def call(url: str, body: dict | None = None, cookie: str = "") -> tuple[int, dict, str]:
    headers = {"Origin": ORIGIN, "Cookie": cookie}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    try:
        with urlopen(Request(url, data=data, headers=headers), timeout=10) as response:
            raw, status = response.read(), response.status
            session = next((value.split(";")[0] for value in response.headers.get_all("Set-Cookie") or []
                            if value.startswith("bq_session=")), "")
    except HTTPError as refused:
        return refused.code, {}, ""
    except OSError:
        return 0, {}, ""
    try:
        parsed = json.loads(raw)
    except ValueError:
        parsed = {}
    return status, parsed, session


def wait(check, label: str) -> None:
    for _ in range(60):
        try:
            if check():
                return
        except Held:
            pass
        time.sleep(1)
    raise Held(f"{label} did not become ready")


def image_python(image: str, platform: str, code: str) -> str:
    return docker("run", "--rm", "--network", "none", "--platform", platform,
                  "--env", "DATABASE_URL=postgresql://unused:unused@db:5432/unused_test", image, "python", "-c", code)


def check(status: dict, candidate: str, previous: str, platform: str, approvals: dict) -> dict:
    state = status["state"]
    if status["journal"].get("status") not in (None, "done"):
        raise Held("An earlier deployment is unresolved")
    if not state.get("commit") or not state.get("revision"):
        raise Held("The server has no recorded production state")
    revision, previous_head = state["revision"], state["image_head"]
    head = image_python(candidate, platform, "from backend.db_schema import head_revision; print(head_revision())")
    pending = json.loads(image_python(candidate, platform, "\n".join([
        "import json",
        "from alembic.script import ScriptDirectory",
        "from backend.db_schema import _config",
        "scripts = ScriptDirectory.from_config(_config())",
        f"found = scripts.iterate_revisions('heads', {revision!r})",
        f"print(json.dumps([s.revision for s in found if s.revision != {revision!r}][::-1]))",
    ])))
    if (head == revision) != (not pending):
        raise Held("The candidate's migrations do not follow the production revision")
    refused = unapproved(pending, approvals)
    if refused:
        raise Held("Migrations not reviewed for automatic deployment: " + ", ".join(refused)
                   + " (operations/release/migrations.json)")

    def record(database_revision: str) -> dict | None:
        """The exception the previous image needs when the schema is ahead of it."""
        if database_revision == previous_head:
            return None
        return {"version": 1, "image_digest": state["images"]["backend"].partition("@")[2],
                "image_commit": state["commit"], "image_schema_revision": previous_head,
                "database_revision": database_revision,
                "evidence_digest": manifests.sha256(f"{state['commit']}:{database_revision}".encode())}

    commit = image_python(candidate, platform, "from backend.build_info import build_commit; print(build_commit())")
    password = secrets.token_hex(20)
    built_for = docker("image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", candidate)
    if built_for != platform:
        raise Held(f"The candidate image is built for {built_for}, not {platform}")
    scripts = [migration_check(approvals[name]) for name in pending]
    checked = []
    with Stack(platform) as stack:
        # The candidate carries every revision, so it builds the empty database up to production's.
        stack.once(candidate, "python", "-c", "from alembic import command; from backend.db_schema import _config; "
                   f"command.upgrade(_config(), {revision!r})")
        before = record(revision)
        if before:
            stack.write_record(previous, before)
        stack.once(previous, "python", "-m", "backend.scripts.create_platform_admin", "--email", EMAIL,
                   "--name", "Release check", "--password-stdin", record=before, stdin=password + "\n")
        stack.serve("baseline", previous, state["commit"], password, before)
        checked.append("previous image on the production revision")
        stack.script(previous, BUSINESS, "seed", "before", before)  # rows that exist before the upgrade
        for script in scripts:
            stack.script(previous, script, "seed", "previous", before)
        if pending:
            stack.once(candidate, "python", "-m", "backend.scripts.db_upgrade")
            checked.append("upgrade with existing rows")
        stack.serve("candidate", candidate, commit, password)
        checked.append("candidate image")
        after = record(head)
        if after:
            stack.write_record(previous, after)
        # Each version reads and changes what the other wrote: candidate, then previous, then candidate again.
        stack.script(candidate, BUSINESS, "verify", "candidate")
        stack.script(previous, BUSINESS, "verify", "previous", after)
        stack.script(candidate, BUSINESS, "verify", "again")
        checked.append("business data through both versions")
        if pending:
            for script in scripts:
                stack.script(candidate, script, "verify", "candidate")
                stack.script(previous, script, "verify", "previous", after)
            checked.append("migration checks")
            stack.serve("rollback", previous, state["commit"], password, after)
            checked.append("previous image on the upgraded revision, after candidate writes")
    return {"baseline_commit": state["commit"], "baseline_images": state["images"], "baseline_revision": revision,
            "candidate_commit": commit, "target_revision": head, "pending": pending, "platform": platform,
            "approvals": {name: approvals[name] for name in pending},
            "check_scripts": {path.name: manifests.sha256(path.read_bytes()) for path in [BUSINESS, *scripts]},
            "checks": checked}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--status", required=True)
    parser.add_argument("--backend-image", required=True)
    parser.add_argument("--platform", default="linux/amd64")
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    status = json.loads(Path(args.status).read_text())
    try:
        previous = status["state"]["images"]["backend"]
        docker("pull", "--platform", args.platform, "--quiet", previous)
        evidence = check(status, args.backend_image, previous, args.platform,
                         json.loads(APPROVALS.read_text()))
    except (Held, KeyError, TypeError) as refused:
        reason = refused if isinstance(refused, Held) else "the server status is incomplete"
        print(f"::error::Release held: {reason}", file=sys.stderr)
        return 1
    Path(args.out).write_text(json.dumps(evidence, indent=2, sort_keys=True) + "\n")
    print("Compatible: " + "; ".join(evidence["checks"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
