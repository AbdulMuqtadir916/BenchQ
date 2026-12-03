"""Every effect the deployer has on the server. Orchestration lives in deploy.py, which tests run against a fake.

Command output can contain settings, so a failure names the step only; nothing a command printed is relayed.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import urlopen

from operations import validate_compose
from operations.deployer import alert, manifest as manifests

# A row count for every table, so a restored copy can be compared with the stopped source.
COUNTS_SQL = (
    "SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', "
    "table_name), false, true, '')))[1]::text FROM information_schema.tables "
    "WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"
)
REVISION_SQL = "SELECT version_num FROM alembic_version"


class CommandFailed(RuntimeError):
    pass


class CommandTimedOut(CommandFailed):
    """Only the docker client was stopped: whatever it started may still be running."""


class Host:
    def __init__(self, settings: dict[str, str]):
        self.settings = settings
        # Shell variables would override the env file, so Compose gets none of the caller's.
        self.environment = {name: os.environ[name] for name in ("PATH", "HOME", "DOCKER_CONFIG") if name in os.environ}
        self.environment["AWS_DEFAULT_REGION"] = settings.get("AWS_REGION", "")

    def _run(self, label: str, args: list[str], *, timeout: int = 300, stdin=None, stdout=None) -> str:
        try:
            result = subprocess.run(args, env=self.environment, stdin=stdin, stdout=stdout or subprocess.PIPE,
                                    stderr=subprocess.PIPE, timeout=timeout)
        except subprocess.TimeoutExpired:
            raise CommandTimedOut(f"{label} timed out") from None
        except OSError as failed:
            raise CommandFailed(f"{label} failed ({type(failed).__name__})") from None
        if result.returncode:
            raise CommandFailed(f"{label} failed (exit {result.returncode})")
        return "" if stdout else result.stdout.decode(errors="replace").strip()

    # Release storage and configuration.
    def _s3(self, key: str) -> str:
        return f"s3://{self.settings['BENCHQ_RELEASE_BUCKET']}/{key}"

    def download(self, key: str, path: Path) -> None:
        self._run("Download from release storage", ["aws", "s3", "cp", "--only-show-errors", self._s3(key), str(path)],
                  timeout=900)

    def upload(self, path: Path, key: str) -> None:
        self._run("Upload to release storage",
                  ["aws", "s3", "cp", "--only-show-errors", "--sse", "AES256", str(path), self._s3(key)], timeout=900)

    def parameter(self, version: int) -> str:
        name = f"{self.settings['BENCHQ_CONFIG_PARAMETER']}:{version}"
        return self._run("Read runtime configuration", ["aws", "ssm", "get-parameter", "--with-decryption", "--name",
                                                        name, "--query", "Parameter.Value", "--output", "text"])

    # Images and Compose.
    def pull(self, image: str) -> None:
        self._run("Pull image", ["docker", "pull", "--quiet", image], timeout=900)

    def has_image(self, image: str) -> bool:
        try:
            self._run("Inspect image", ["docker", "image", "inspect", "--format", "{{.Id}}", image])
        except CommandFailed:
            return False  # absent, or unknown: either way room is kept for it
        return True

    def local_images(self, repository: str) -> list[str]:
        """This repository's images on disk, as the digest references the deployer pulls."""
        text = self._run("List images", ["docker", "image", "ls", "--digests", "--format",
                                         "{{.Repository}}@{{.Digest}}", repository])
        return sorted({line for line in text.splitlines() if line.startswith(f"{repository}@sha256:")})

    def remove_image(self, image: str) -> None:
        self._run("Remove old image", ["docker", "image", "rm", image])  # never forced

    def image_roots(self) -> list[Path]:
        """Where Docker writes images and volumes. Its containerd image store is a separate directory."""
        root = self._run("Find Docker storage", ["docker", "info", "--format", "{{.DockerRootDir}}"])
        containerd = Path("/var/lib/containerd")
        return [Path(root), *([containerd] if containerd.is_dir() else [])]

    def postgres_major(self, image: str) -> int:
        text = self._run("Read Postgres version", ["docker", "run", "--rm", "--network", "none", "--entrypoint",
                                                   "postgres", image, "--version"])
        return int(text.split()[-1].split(".")[0]) if "PostgreSQL" in text else 0

    def validate_compose(self, env_file: Path) -> None:
        errors = validate_compose.validate(validate_compose.resolve(str(env_file)))
        if errors:
            raise CommandFailed("Production Compose refused: " + "; ".join(errors))

    def compose(self, env_file: Path, *args: str, timeout: int = 600, label: str = "", stdin=None, stdout=None) -> str:
        command = ["docker", "compose", "--env-file", str(env_file), "-f", str(manifests.COMPOSE), *args]
        return self._run(label or f"Compose {args[0]}", command, timeout=timeout, stdin=stdin, stdout=stdout)

    # Database. `$POSTGRES_USER`/`$POSTGRES_DB` are the db container's own variables.
    def _psql(self, env_file: Path, sql: str) -> str:
        return self.compose(env_file, "exec", "-T", "db", "sh", "-c",
                            'exec psql -X -q -At -F "|" -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"',
                            "psql", sql, label="Read database")

    def revision(self, env_file: Path) -> str:
        return self._psql(env_file, REVISION_SQL)

    def counts(self, env_file: Path) -> str:
        return self._psql(env_file, COUNTS_SQL)

    def other_sessions(self, env_file: Path) -> int:
        """Client connections besides this query's. A killed client's statement runs on until its session ends."""
        return int(self._psql(env_file, "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                                        "AND backend_type = 'client backend' AND pid <> pg_backend_pid()"))

    def remove_container(self, name: str) -> bool:
        """Kill and remove a one-off container. True only when it is confirmed gone."""
        try:
            self._run("Remove container", ["docker", "rm", "--force", name])
        except CommandFailed:
            pass  # usually already removed by `run --rm`; the listing below is the answer
        try:
            return not self._run("List containers", ["docker", "ps", "--all", "--quiet", "--filter", f"name=^/{name}$"])
        except CommandFailed:
            return False

    def database_bytes(self, env_file: Path) -> int:
        return int(self._psql(env_file, "SELECT pg_database_size(current_database())"))

    def dump(self, env_file: Path, path: Path) -> None:
        with path.open("wb") as output:
            os.fchmod(output.fileno(), 0o600)
            self.compose(env_file, "exec", "-T", "db", "sh", "-c",
                         'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
                         label="Database backup", timeout=1800, stdout=output)

    def restore_check(self, image: str, path: Path, name: str) -> tuple[str, str]:
        """Restore into a throwaway Postgres with no network, and return its revision and row counts."""
        user, database = self.settings["POSTGRES_USER"], self.settings["POSTGRES_DB"]
        try:  # a start that fails or times out can still leave the container behind
            self._run("Start scratch database", [
                "docker", "run", "--detach", "--name", name, "--network", "none", "--env", f"POSTGRES_USER={user}",
                "--env", f"POSTGRES_DB={database}", "--env", "POSTGRES_HOST_AUTH_METHOD=trust", image])
            for attempt in range(60):
                try:  # TCP only answers once the image's first-start setup has finished
                    self._run("Wait for scratch database",
                              ["docker", "exec", name, "pg_isready", "-h", "127.0.0.1", "-U", user, "-d", database])
                    break
                except CommandFailed:
                    if attempt == 59:
                        raise
                    time.sleep(2)
            with path.open("rb") as source:
                self._run("Scratch restore", ["docker", "exec", "-i", name, "pg_restore", "--exit-on-error",
                                              "--no-owner", "--no-privileges", "-U", user, "-d", database],
                          stdin=source, timeout=3600)
            query = ["docker", "exec", name, "psql", "-X", "-q", "-At", "-F", "|", "-v", "ON_ERROR_STOP=1",
                     "-U", user, "-d", database, "-c"]
            return (self._run("Read scratch database", [*query, REVISION_SQL]),
                    self._run("Read scratch database", [*query, COUNTS_SQL]))
        finally:
            try:
                self._run("Remove scratch database", ["docker", "rm", "--force", "--volumes", name])
            except CommandFailed:
                self.alert("BenchQ: a scratch database copy of production could not be removed. Remove it by hand.")

    def free_bytes(self, path: Path) -> int:
        return shutil.disk_usage(path).free

    def http(self, url: str) -> tuple[int, dict]:
        """Status and JSON body (empty when not JSON). 0 when nothing answered."""
        try:
            with urlopen(url, timeout=10) as response:
                status, body = response.status, response.read(65536)
        except HTTPError as refused:
            status, body = refused.code, b""
        except OSError:
            return 0, {}
        try:
            parsed = json.loads(body)
        except ValueError:
            return status, {}
        return status, parsed if isinstance(parsed, dict) else {}

    def wait(self, seconds: float) -> None:
        time.sleep(seconds)

    def alert(self, message: str) -> None:
        alert.send(self.settings.get("BENCHQ_ALERT_WEBHOOK", ""), message)
