"""The server-side deployer. One run at a time, journaled, and it stops rather than guesses.

    python3 -m operations.deployer.deploy deploy --release ID --manifest-sha256 sha256:… --config-version N
    python3 -m operations.deployer.deploy refresh-config --config-version N
    python3 -m operations.deployer.deploy status | check | disable | enable | resolve
    python3 -m operations.deployer.deploy init --commit … --sequence 0 --frontend-image … --backend-image … \
        --image-head … --config-version N

Exit 0: done. 1: held or rolled back, the previous release is serving. 2: blocked, maintenance stays on.
Setup and recovery: operations/DEPLOYER.md. It never runs `alembic downgrade` and never restores production.
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
from pathlib import Path
import sys
import time

from operations.deployer import envfile, manifest as manifests
from operations.deployer.host import CommandFailed, CommandTimedOut, Host

HEADROOM = 3 * 1024 ** 3
# Room kept for an image that still has to be pulled and unpacked. The static settings file can override each.
IMAGE_RESERVE_GB = {"backend": 7, "frontend": 1}
COMPATIBILITY_NAME = "schema-compatibility.json"
SERVICES = ("backend", "worker", "frontend")
FRONTEND = "http://127.0.0.1:3000"
# The server's static file holds these for Compose; the rest of that file is the deployer's own.
COMPOSE_SETTINGS = (
    "BENCHQ_PROJECT_NAME", "BENCHQ_PLATFORM", "POSTGRES_IMAGE", "POSTGRES_USER", "POSTGRES_DB", "POSTGRES_PASSWORD",
    "DB_VOLUME", "CODEX_AUTH_VOLUME", "ANTIGRAVITY_AUTH_VOLUME", "LINKEDIN_AUTH_DIR", "BACKUP_DIR",
    "DEPLOYMENT_STATE_DIR", "CSP_REPORT_ONLY",
)


class Held(RuntimeError):
    """Nothing in production changed."""
    code = 1


class RolledBack(Held):
    """The previous release is serving again."""


class Blocked(RuntimeError):
    """The state is not certain: maintenance stays on until a person resolves it."""
    code = 2


class Deployer:
    def __init__(self, host, settings: dict[str, str], root: Path, maintenance: Path):
        self.host = host
        self.settings = settings
        self.root = root
        self.maintenance = maintenance
        self.env_file = root / "deployment.env"
        self._midway = None  # the last journaled step while this run's deployment is unfinished

    # Files.
    def _read(self, name: str) -> dict | None:
        try:
            return json.loads((self.root / name).read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def _write(self, name: str, value: dict) -> None:
        envfile.write_private(self.root / name, json.dumps(value, indent=2, sort_keys=True) + "\n")

    def _step(self, journal: dict, step: str, status: str = "running") -> None:
        journal.update(step=step, status=status, updated_at=int(time.time()))
        journal["steps"].append(step)
        self._write("journal.json", journal)
        self._midway = None if status == "done" else step  # unchanged when the write fails

    def _state(self) -> dict:
        state = self._read("state.json")
        if state is None:
            raise Held("The deployer has no recorded production state; run init (operations/DEPLOYER.md)")
        return state

    def _config_file(self, version: int) -> Path:
        return self.root / "config" / f"backend-{version}.env"

    def _deliver_config(self, version: int) -> None:
        """Store one version of the runtime configuration. A bad version never replaces a working one."""
        path = self._config_file(version)
        text = self.host.parameter(version) + "\n"
        try:
            values = envfile.parse(text)
        except ValueError:
            raise Held("The delivered runtime configuration is unreadable") from None
        missing = [name for name in ("DATABASE_URL", "AI_SETTINGS_ENCRYPTION_KEY") if not values.get(name)]
        if missing:
            raise Held("The delivered runtime configuration is missing " + ", ".join(missing))
        path.parent.mkdir(mode=0o700, exist_ok=True)
        envfile.write_private(path, text)

    def _record_path(self) -> Path:
        return Path(self.settings["DEPLOYMENT_STATE_DIR"]) / COMPATIBILITY_NAME

    def _use(self, release: dict, validating: bool) -> None:
        """Point Compose at one release. A release behind the database gets the tested compatibility record."""
        values = {name: self.settings[name] for name in COMPOSE_SETTINGS if self.settings.get(name)}
        values.update(
            FRONTEND_IMAGE=release["images"]["frontend"],
            BACKEND_IMAGE=release["images"]["backend"],
            BACKEND_DIGEST=release["images"]["backend"].partition("@")[2],
            BACKEND_ENV_FILE=str(self._config_file(release["config_version"])),
            BENCHQ_VALIDATION_MODE="true" if validating else "false",
        )
        record = release.get("compatibility")
        if record:
            envfile.write_private(self._record_path(), json.dumps(record) + "\n")
            values["BENCHQ_SCHEMA_COMPATIBILITY_FILE"] = f"/run/benchq/{COMPATIBILITY_NAME}"
        envfile.write_private(self.env_file, envfile.render(values))

    # Maintenance and probes.
    def _maintenance(self, on: bool) -> None:
        marker = self.maintenance / "active"
        if on:
            marker.touch(mode=0o644)
            marker.chmod(0o644)
        else:
            marker.unlink(missing_ok=True)

    def _expect(self, url: str, status: int, label: str, matches=lambda body: True) -> None:
        for attempt in range(20):
            got, body = self.host.http(url)
            if got == status and matches(body):
                return
            if attempt < 19:
                self.host.wait(3)
        raise CommandFailed(f"{label} did not answer as expected (wanted {status}, got {got})")

    def _start(self, release: dict, validating: bool) -> None:
        self._use(release, validating)
        self.host.compose(self.env_file, "up", "-d", "--no-deps", "--force-recreate", "--wait", "--wait-timeout", "300",
                          *SERVICES, label="Start services")
        if len(self.host.compose(self.env_file, "ps", "-q", "worker").split()) != 1:
            raise CommandFailed("Exactly one worker is required")
        mode = "validation" if validating else "serving"
        self._expect(f"{FRONTEND}/sign-in", 200, "Frontend")
        self._expect(f"{FRONTEND}/health", 200, "API identity",
                     lambda body: body.get("commit") == release["commit"] and body.get("mode") == mode)
        self._expect(f"{FRONTEND}/api/auth/me", 503 if validating else 401, "API business routes")

    def _stop(self) -> None:
        self.host.compose(self.env_file, "stop", "--timeout", "120", *SERVICES, label="Stop services")

    def _open(self) -> None:
        self._maintenance(False)
        public = self.settings["BENCHQ_PUBLIC_URL"].rstrip("/")
        self._expect(f"{public}/sign-in", 200, "Public site")
        self._expect(f"{public}/health", 200, "Public health", lambda body: body.get("mode") == "serving")

    # Recovery.
    def _halt(self) -> str:
        """Maintenance on, nothing processing. Returns what could not be done or confirmed, for the alert."""
        problems = ""
        try:
            self._maintenance(True)
        except OSError:
            problems += "; maintenance mode could not be switched on"
        try:
            self.host.compose(self.env_file, "stop", "--timeout", "120", "backend", "worker", label="Stop services")
        except CommandFailed:
            pass  # the listing below is the answer
        try:  # a container between restarts comes back by itself, so it counts as running
            running = self.host.compose(self.env_file, "ps", "--status", "running", "--status", "restarting", "-q",
                                        "backend", "worker", label="List services").strip()
        except CommandFailed:
            running = "unknown"
        return problems + ("; the API or worker may still be running" if running else "")

    def _block(self, journal: dict, reason: str):
        reason += self._halt()
        try:
            self._step(journal, "blocked", "blocked")
        except OSError:
            reason += "; the journal could not be written"
        raise Blocked(reason)

    def _resume(self, journal: dict, previous: dict, reason: str):
        """Bring the previous release back. Only called when the database is what that release can run on."""
        try:
            self._maintenance(True)
            self._stop()
            self._start(previous, validating=False)
            self._open()
        except (CommandFailed, OSError):
            self._block(journal, f"{reason}; the previous release could not be restored")
        self._step(journal, "rolled-back", "done")
        raise RolledBack(f"{reason}; the previous release is serving again")

    # The switch from one release to another, shared by deploy and refresh-config.
    def _require_disk(self, needed: int) -> None:
        """The same room is wanted wherever images, volumes and backups are written, which may be one disk."""
        for path in (*self.host.image_roots(), self.root):
            free = self.host.free_bytes(path)
            if free < needed:
                raise Held(f"Not enough free disk at {path} for the images, backup and scratch restore: "
                           f"{free // 1024 ** 3} GB free, {-(-needed // 1024 ** 3)} GB needed")

    def _preflight(self, previous: dict, candidate: dict, pending: list) -> None:
        """Everything that can be checked while the running release keeps serving."""
        self._use(candidate, validating=True)
        size = self.host.database_bytes(self.env_file) if pending else 0
        incoming = sum(int(self.settings.get(f"BENCHQ_{name.upper()}_IMAGE_RESERVE_GB") or IMAGE_RESERVE_GB[name])
                       for release in (candidate, previous) for name, image in release["images"].items()
                       if not self.host.has_image(image))
        self._require_disk(incoming * 1024 ** 3 + HEADROOM + 3 * size)
        for image in candidate["images"].values():
            self.host.pull(image)
        for image in previous["images"].values():
            self.host.pull(image)  # the rollback pair must be on disk before anything stops
        if self.host.postgres_major(self.settings["POSTGRES_IMAGE"]) != 16:
            raise Held("The database image is not Postgres 16")
        self.host.validate_compose(self.env_file)
        for role in ("api", "worker"):
            self.host.compose(self.env_file, "run", "--rm", "--no-deps", "backend", "python", "-m",
                              "backend.scripts.check_config", "--role", role, label=f"Configuration check ({role})")
        self._require_disk(HEADROOM + 3 * size)  # again, with the images now on disk
        if not (self.maintenance / "ready").is_file():
            raise Held("The maintenance control directory is not set up")

    def _switch(self, journal: dict, previous: dict, candidate: dict, release: dict | None) -> None:
        pending = release["schema"]["pending"] if release else []
        try:
            self._preflight(previous, candidate, pending)
        except Exception:
            self._use(previous, validating=False)  # leave Compose pointing at what is running
            raise
        if release:  # from here a failed release is not replayed; a failure before this can be retried
            self._write("state.json", dict(self._state(), attempted=release["sequence"]))
        self._step(journal, "maintenance")
        public = self.settings["BENCHQ_PUBLIC_URL"].rstrip("/")
        try:
            self._maintenance(True)
            self._expect(f"{public}/sign-in", 503, "Maintenance mode")
        except (CommandFailed, OSError):
            self._maintenance(False)
            self._step(journal, "held", "done")
            raise Held("The public site did not enter maintenance mode; nothing was stopped") from None
        try:
            self._use(previous, validating=False)
            self._stop()
        except (CommandFailed, OSError):
            self._resume(journal, previous, "The running release could not be stopped")

        if pending:
            self._migrate(journal, previous, candidate, release)

        try:
            self._step(journal, "validating")
            self._start(candidate, validating=True)
            self._step(journal, "activating")  # from here the new release can write
            self._start(candidate, validating=False)
            self._open()
        except (CommandFailed, OSError) as failed:
            self._roll_back(journal, previous, candidate, release, str(failed))

    def _migrate(self, journal: dict, previous: dict, candidate: dict, release: dict) -> None:
        before = journal["revision"]
        target = release["schema"]["target_revision"]
        backup = self.root / "backups" / f"{release['release_id']}.dump"
        try:
            self._step(journal, "backup")
            backup.parent.mkdir(mode=0o700, exist_ok=True)
            for old in backup.parent.glob("*.dump"):
                old.unlink()  # the off-server copies are the retained ones
            counts = self.host.counts(self.env_file)
            self.host.dump(self.env_file, backup)
            key = f"backups/{release['release_id']}/db.dump"
            copy = backup.with_suffix(".downloaded")
            try:
                self.host.upload(backup, key)
                self.host.download(key, copy)
                if manifests.file_sha256(copy) != manifests.file_sha256(backup):
                    raise CommandFailed("The off-server backup does not match the dump")
                restored = self.host.restore_check(self.settings["POSTGRES_IMAGE"], copy,
                                                   f"benchq-restore-{release['release_id']}")
            finally:
                copy.unlink(missing_ok=True)
            if restored != (before, counts):
                raise CommandFailed("The restored backup does not match production")
        except (CommandFailed, OSError) as failed:
            self._resume(journal, previous, f"Backup not verified, database unchanged ({failed})")

        self._step(journal, "migrating")
        self._use(candidate, validating=True)
        failed = None
        container = f"benchq-migrate-{release['release_id']}"
        try:
            self.host.compose(self.env_file, "--profile", "deployment", "run", "--rm", "--no-deps", "--name", container,
                              "migrate", label="Migration", timeout=1800)
        except CommandFailed as error:
            failed = error
        if failed:
            # A migration can commit part of its work (an autocommit block) while the revision and row counts stay
            # the same, so nothing read from here proves a rollback. A person looks before anything runs again.
            stopped = self.host.remove_container(container) and self._database_quiet()
            how = "timed out" if isinstance(failed, CommandTimedOut) else "failed"
            self._block(journal, f"The migration {how}" + ("" if stopped else " and may still be running")
                        + "; inspect the database before resuming")
        try:
            revision = self.host.revision(self.env_file)
        except CommandFailed:
            self._block(journal, "The migration result is unknown: the database could not be read")
        if revision != target:
            self._block(journal, "The migration is partial or its result is unexpected")
        journal["revision"] = target
        self._step(journal, "migrated")

    def _database_quiet(self) -> bool:
        for attempt in range(10):
            try:
                if self.host.other_sessions(self.env_file) == 0:
                    return True
            except CommandFailed:
                pass
            if attempt < 9:
                self.host.wait(3)
        return False

    def _roll_back(self, journal: dict, previous: dict, candidate: dict, release: dict | None, reason: str):
        wrote = "activating" in journal["steps"]
        try:
            self._maintenance(True)
            self._use(candidate, validating=True)
            self._stop()
            revision = self.host.revision(self.env_file)
        except (CommandFailed, OSError):
            self._block(journal, f"{reason}; the database state could not be confirmed")
        if revision != journal["revision"]:
            self._block(journal, f"{reason}; the database revision is not the expected one")
        if release and release["schema"]["pending"]:
            previous = dict(previous, compatibility=self._compatibility(previous, release))
            state = self._state()
            state.update(compatibility=previous["compatibility"], revision=revision)
            self._write("state.json", state)
        if wrote:
            reason += " (the new release had already started writing: check recent activity)"
        self._resume(journal, previous, reason)

    @staticmethod
    def _compatibility(previous: dict, release: dict) -> dict:
        return {
            "version": 1,
            "image_digest": previous["images"]["backend"].partition("@")[2],
            "image_commit": previous["commit"],
            "image_schema_revision": previous["image_head"],
            "database_revision": release["schema"]["target_revision"],
            "evidence_digest": release["schema"]["evidence_digest"],
        }

    # Commands.
    def deploy(self, release_id: str, manifest_digest: str, config_version: int) -> str:
        if not manifests.RELEASE_ID.fullmatch(release_id) or not manifests.DIGEST.fullmatch(manifest_digest):
            raise Held("The release id or manifest digest is malformed")
        state = self._ready()
        path = self.root / "manifest.json"
        self.host.download(f"releases/{release_id}/manifest.json", path)
        try:
            release = manifests.load(path.read_bytes(), manifest_digest)
        except manifests.ManifestError as refused:
            raise Held(str(refused)) from None
        if release["release_id"] != release_id:
            raise Held("The manifest belongs to another release")
        if release["sequence"] <= max(state["sequence"], state.get("attempted", 0)):
            raise Held("A newer or the same release was already deployed or attempted")
        expected = {key: state[key] for key in ("commit", "images", "revision", "image_head")}
        if release["baseline"] != expected:
            raise Held("Production changed since this release was tested; run the release again")
        if release["platform"] != self.settings["BENCHQ_PLATFORM"]:
            raise Held("The release was built for another platform than this server")
        if release["compose_digest"] != manifests.compose_digest():
            raise Held("The release needs a newer production Compose file; update the deployer first")
        self._deliver_config(config_version)
        candidate = {"commit": release["commit"], "images": release["images"], "config_version": config_version}
        self._check_live_revision(state)
        journal = self._journal("deploy", release_id, state)
        self._switch(journal, state, candidate, release)
        note = self._record(journal, dict(
            candidate, sequence=release["sequence"], attempted=release["sequence"], release_id=release_id,
            revision=release["schema"]["target_revision"], image_head=release["schema"]["target_revision"],
            compatibility=None, previous={key: state[key] for key in ("commit", "images", "release_id")},
        ))
        return f"deployed {release_id}{note}"

    def refresh_config(self, config_version: int) -> str:
        """Recreate the current images with another configuration version; back to the old one if that fails."""
        state = self._ready()
        self._deliver_config(config_version)
        self._check_live_revision(state)
        candidate = dict(state, config_version=config_version)
        journal = self._journal("refresh-config", state["release_id"], state)
        self._switch(journal, state, candidate, None)
        note = self._record(journal, candidate)
        return f"configuration {config_version} active{note}"

    def _ready(self) -> dict:
        if (self.root / "disabled").exists():
            raise Held("Deployments are disabled on this server")
        journal = self._read("journal.json")
        if journal and journal["status"] != "done":
            raise Blocked(f"An earlier {journal['action']} is unresolved at step {journal['step']}; "
                          "inspect it, then run resolve")
        return self._state()

    def _check_live_revision(self, state: dict) -> None:
        self._use(state, validating=False)
        if self.host.revision(self.env_file) != state["revision"]:
            raise Held("The live database revision is not the recorded one")

    def _journal(self, action: str, release_id: str, state: dict) -> dict:
        return {"action": action, "release_id": release_id, "revision": state["revision"], "steps": [],
                "step": "checking", "status": "done"}  # nothing is unresolved until maintenance starts

    def _record(self, journal: dict, state: dict) -> str:
        """Record a release that is serving, then tidy up. Returns anything to add to the success message."""
        self._write("state.json", state)
        if not state.get("compatibility"):
            self._record_path().unlink(missing_ok=True)
        self._step(journal, "complete", "done")
        keep = self._config_file(state["config_version"])
        older = sorted((p for p in keep.parent.glob("backend-*.env") if p != keep), key=lambda p: p.stat().st_mtime)
        for path in older[:-1]:  # one previous version stays for recovery
            try:
                path.unlink()
            except OSError:
                pass  # the release is recorded; a leftover file must not report it as failed
        return self._remove_old_images(state)

    def _remove_old_images(self, state: dict) -> str:
        """Keep the serving pair and the one before it. Only this repository's two images are ever looked at."""
        kept = {image for release in (state, state.get("previous") or {})
                for image in release.get("images", {}).values()}
        failed = 0
        try:
            for name in ("frontend", "backend"):
                for image in self.host.local_images(manifests.IMAGE_PREFIX + name):
                    if image in kept:
                        continue
                    try:
                        self.host.remove_image(image)
                    except CommandFailed:
                        failed += 1  # Docker refuses an image that a container still uses
        except Exception:  # the release is serving and recorded: tidying up must not report it as failed
            return "; old images could not be cleaned up"
        return f"; {failed} old image(s) could not be removed" if failed else ""

    def init(self, state: dict) -> str:
        """Record what production runs today. Reads the live revision; changes nothing."""
        if self._read("state.json") is not None:
            raise Held("State already exists; remove it deliberately before initialising again")
        for image in state["images"].values():
            if not manifests.IMAGE.fullmatch(image):
                raise Held("Images must be ghcr.io references with a digest")
        if not manifests.COMMIT.fullmatch(state["commit"]):
            raise Held("The commit must be the full 40 characters")
        state["release_id"] = manifests.release_id(max(state["sequence"], 0), state["commit"])
        self._deliver_config(state["config_version"])
        self._use(state, validating=False)
        state["revision"] = self.host.revision(self.env_file)
        if state["revision"] != state["image_head"]:
            raise Held("The live database is not at the image's schema head")
        self._write("state.json", state)
        return f"initialised at {state['release_id']}, revision {state['revision']}"

    def resolve(self) -> str:
        """A person has inspected production and made state.json true. Maintenance is theirs to lift."""
        journal = self._read("journal.json")
        if not journal or journal["status"] == "done":
            return "nothing to resolve"
        self._step(journal, "resolved-by-operator", "done")
        return "resolved; check state.json and the maintenance marker before the next release"

    def status(self) -> dict:
        state = self._read("state.json") or {}
        journal = self._read("journal.json") or {}
        return {
            "state": {k: state.get(k) for k in ("release_id", "sequence", "commit", "images", "revision",
                                                  "image_head", "config_version")},
            "journal": {k: journal.get(k) for k in ("action", "release_id", "step", "status")},
            "disabled": (self.root / "disabled").exists(),
            "maintenance": (self.maintenance / "active").exists(),
        }

    def check(self) -> str:
        """For boot and monitoring: alert when production is not plainly serving."""
        problems = []
        status = self.status()
        if status["journal"]["status"] not in (None, "done"):
            problems.append(f"unresolved deployment at step {status['journal']['step']}")
        if status["maintenance"]:
            problems.append("maintenance mode is on")
        code, body = self.host.http(f"{FRONTEND}/health")
        if code != 200 or body.get("mode") != "serving":
            problems.append("the app is not serving" if code != 200 else "the app is still in validation mode")
        if problems:
            raise Held("; ".join(problems))
        return "serving"

    def run(self, action, *, label: str) -> int:
        """One deployment action under the exclusive lock, with an alert for every outcome."""
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (self.root / "lock").open("w") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return self._report(1, f"{label} held: another deployment is running")
            try:
                return self._report(0, f"{label}: {action()}")
            except (Held, Blocked) as stopped:
                kind = "BLOCKED" if isinstance(stopped, Blocked) else (
                    "rolled back" if isinstance(stopped, RolledBack) else "held")
                return self._report(stopped.code, f"{label} {kind}: {stopped}")
            except CommandFailed as failed:
                return self._report(*self._unexpected(label, str(failed)))
            except Exception as failed:  # never print an unknown error's text: it can carry settings
                return self._report(*self._unexpected(label, type(failed).__name__))

    def _unexpected(self, label: str, reason: str) -> tuple[int, str]:
        step = self._midway
        if step is None:
            journal = self._read("journal.json")
            step = journal["step"] if journal and journal["status"] != "done" else None
        if step is not None:
            return 2, f"{label} BLOCKED at step {step}: {reason}{self._halt()}"
        return 1, f"{label} held: {reason}"

    def _report(self, code: int, message: str) -> int:
        print(message, file=sys.stderr if code else sys.stdout)
        self.host.alert(f"BenchQ {message}")
        return code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--settings", default="/etc/benchq/runtime/static.env")
    parser.add_argument("--root", default="/var/lib/benchq-deployer")
    parser.add_argument("--maintenance", default="/var/lib/benchq-maintenance")
    commands = parser.add_subparsers(dest="command", required=True)
    deploy = commands.add_parser("deploy")
    deploy.add_argument("--release", required=True)
    deploy.add_argument("--manifest-sha256", required=True)
    deploy.add_argument("--config-version", required=True, type=int)
    commands.add_parser("refresh-config").add_argument("--config-version", required=True, type=int)
    init = commands.add_parser("init")
    for name in ("commit", "frontend-image", "backend-image", "image-head"):
        init.add_argument(f"--{name}", required=True)
    init.add_argument("--sequence", type=int, default=0)
    init.add_argument("--config-version", required=True, type=int)
    for name in ("status", "check", "disable", "enable", "resolve"):
        commands.add_parser(name)
    args = parser.parse_args(argv)

    settings = envfile.parse(Path(args.settings).read_text(encoding="utf-8"))
    deployer = Deployer(Host(settings), settings, Path(args.root), Path(args.maintenance))
    if args.command == "status":
        print(json.dumps(deployer.status(), sort_keys=True))
        return 0
    if args.command == "check":
        try:
            print(deployer.check())
            return 0
        except Held as problem:
            print(str(problem), file=sys.stderr)
            deployer.host.alert(f"BenchQ check: {problem}")
            return 1
    if args.command in ("disable", "enable"):  # no lock: it must work while a deployment runs
        deployer.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        marker = deployer.root / "disabled"
        marker.touch() if args.command == "disable" else marker.unlink(missing_ok=True)
        print(f"deployments {args.command}d")
        return 0
    actions = {
        "deploy": lambda: deployer.deploy(args.release, args.manifest_sha256, args.config_version),
        "refresh-config": lambda: deployer.refresh_config(args.config_version),
        "init": lambda: deployer.init({
            "commit": args.commit, "sequence": args.sequence, "image_head": args.image_head,
            "images": {"frontend": args.frontend_image, "backend": args.backend_image},
            "config_version": args.config_version, "compatibility": None}),
        "resolve": deployer.resolve,
    }
    return deployer.run(actions[args.command], label=args.command)


if __name__ == "__main__":
    os.umask(0o077)
    sys.exit(main())
