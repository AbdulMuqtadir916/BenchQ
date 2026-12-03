"""Validate resolved production Compose without printing its secret-bearing configuration."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import unquote, urlsplit

COMPOSE = Path(__file__).with_name("compose.production.yml")


def validate(model: dict) -> list[str]:
    errors = []
    services = model.get("services", {})
    if set(services) != {"db", "backend", "worker", "frontend", "migrate"}:
        return ["Unexpected production service set"]
    for name, service in services.items():
        if not re.fullmatch(r"[^\s]+@sha256:[0-9a-f]{64}", service.get("image", "")):
            errors.append(f"{name}: immutable image digest required")
        if service.get("build") or service.get("privileged") or service.get("network_mode") == "host":
            errors.append(f"{name}: build/privileged/host-network configuration refused")
        ports = service.get("ports", [])
        if name == "frontend":
            if (len(ports) != 1 or ports[0].get("host_ip") != "127.0.0.1" or ports[0].get("target") != 3000
                    or str(ports[0].get("published")) != "3000" or ports[0].get("protocol", "tcp") != "tcp"):
                errors.append("frontend: exactly one loopback frontend port required")
            if service.get("environment", {}).get("BACKEND_URL") != "http://backend:8000":
                errors.append("frontend: backend service address required")
            if set(service.get("environment", {})) - {"BACKEND_URL", "CSP_REPORT_ONLY"}:
                errors.append("frontend: unexpected runtime environment setting")
        elif ports:
            errors.append(f"{name}: public ports refused")
        if name != "migrate" and service.get("restart") != "unless-stopped":
            errors.append(f"{name}: restart policy required")
        if name != "migrate" and (not service.get("healthcheck", {}).get("test")
                                  or service.get("healthcheck", {}).get("disable")):
            errors.append(f"{name}: readiness/health check required")
        for mount in service.get("volumes", []):
            if mount.get("type") == "bind":
                if not Path(mount.get("source", "")).is_absolute() or mount.get("bind", {}).get("create_host_path") is not False:
                    errors.append(f"{name}: bind must use an existing absolute source")
                if mount.get("target") not in {"/root/.linkedin_api", "/app/backups", "/run/benchq"}:
                    errors.append(f"{name}: unexpected bind target")
                if mount.get("target") == "/run/benchq" and not mount.get("read_only"):
                    errors.append(f"{name}: deployment records must be mounted read-only")
    # The existing data volume is Postgres 16. This reads the written tag only; it cannot see inside the digest.
    if not re.search(r"(^|/)postgres:16([.-][\w.-]*)?@sha256:", services["db"].get("image", "")):
        errors.append("db: a postgres:16 tag is required beside the digest")
    backend_image = services["backend"].get("image", "")
    for name in ("backend", "worker", "migrate"):
        service = services[name]
        env = service.get("environment", {})
        if service.get("image") != backend_image or env.get("BENCHQ_IMAGE_DIGEST") != backend_image.partition("@")[2]:
            errors.append(f"{name}: image identity must match backend digest")
        if env.get("BENCHQ_ENV") != "production" or env.get("BENCHQ_MIGRATION_OWNER") != "deployer":
            errors.append(f"{name}: production/deployer settings required")
        if env.get("BENCHQ_VALIDATION_MODE") not in ("true", "false"):
            errors.append(f"{name}: explicit valid processing mode required")
        if env.get("BENCHQ_SCHEMA_COMPATIBILITY_FILE", "") not in ("", "/run/benchq/schema-compatibility.json"):
            errors.append(f"{name}: unexpected compatibility record path")
    if services["migrate"].get("profiles") != ["deployment"] or services["migrate"].get("restart") != "no":
        errors.append("migrate: one-shot deployment profile required")
    for name in ("pgdata", "codex_auth", "antigravity_auth"):
        volume = model.get("volumes", {}).get(name, {})
        if volume.get("external") is not True or not volume.get("name"):
            errors.append(f"{name}: explicit existing volume required")
    database = services["db"].get("environment", {})
    for name in ("backend", "worker", "migrate"):
        try:
            address = urlsplit(services[name].get("environment", {}).get("DATABASE_URL", ""))
            if (address.hostname != "db" or unquote(address.username or "") != database.get("POSTGRES_USER")
                    or unquote(address.password or "") != database.get("POSTGRES_PASSWORD")
                    or unquote(address.path.lstrip("/")) != database.get("POSTGRES_DB")):
                errors.append(f"{name}: database connection does not match the configured database")
        except ValueError:
            errors.append(f"{name}: invalid database connection")
    return errors


def resolve(env_file: str) -> dict:
    result = subprocess.run(["docker", "compose", "--env-file", env_file, "-f", str(COMPOSE),
                             "--profile", "deployment", "config", "--format", "json"],
                            capture_output=True, text=True)
    if result.returncode:
        # Compose's output can contain interpolated credentials; never relay it.
        raise RuntimeError("Cannot resolve production Compose; check required variables and runtime files")
    return json.loads(result.stdout)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", required=True)
    args = parser.parse_args()
    try:
        errors = validate(resolve(args.env_file))
    except (OSError, ValueError, RuntimeError):
        print("Production Compose validation failed; verify required settings and runtime files", file=sys.stderr)
        return 1
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print("Production Compose valid: digest images, isolated ports, existing storage, deployer-owned migrations")
    return 0


if __name__ == "__main__":
    sys.exit(main())
