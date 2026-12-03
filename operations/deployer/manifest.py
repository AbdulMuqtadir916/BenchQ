"""The release manifest: what CI tested, and the only thing the deployer will deploy. No secrets go in it."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re

VERSION = 1
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
COMMIT = re.compile(r"[0-9a-f]{40}")
REVISION = re.compile(r"[0-9a-z_]{1,64}")
RELEASE_ID = re.compile(r"[0-9]{1,12}-[0-9a-f]{12}")
IMAGE = re.compile(r"ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}")
COMPOSE = Path(__file__).resolve().parents[1] / "compose.production.yml"
REPOSITORY = "AbdulMuqtadir916/BenchQ"
IMAGE_PREFIX = "ghcr.io/" + REPOSITORY.split("/")[0].lower() + "/benchq-"
PLATFORM = re.compile(r"linux/(amd64|arm64)")
# What compatibility.py records; the deployer refuses a release that does not carry them.
CHECKS = ("previous image on the production revision", "candidate image", "business data through both versions")
MIGRATION_CHECKS = ("upgrade with existing rows", "migration checks",
                    "previous image on the upgraded revision, after candidate writes")


class ManifestError(RuntimeError):
    pass


def release_id(sequence: int, commit: str) -> str:
    return f"{sequence}-{commit[:12]}"


def sha256(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def file_sha256(path: Path) -> str:
    """For files that may not fit in memory, such as a database dump."""
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return "sha256:" + digest.hexdigest()


def compose_digest() -> str:
    return sha256(COMPOSE.read_bytes())


def dumps(manifest: dict) -> bytes:
    return (json.dumps(manifest, indent=2, sort_keys=True) + "\n").encode()


def validate(manifest: dict) -> dict:
    """Return the manifest, or raise naming the first field that is missing or malformed."""

    def need(path: str, pattern: re.Pattern):
        value = manifest
        for key in path.split("."):
            value = value.get(key) if isinstance(value, dict) else None
        if not isinstance(value, str) or not pattern.fullmatch(value):
            raise ManifestError(f"Manifest field {path} is missing or malformed")

    if not isinstance(manifest, dict) or manifest.get("version") != VERSION:
        raise ManifestError("Unknown manifest version")
    sequence = manifest.get("sequence")
    if type(sequence) is not int or sequence < 1:
        raise ManifestError("Manifest field sequence is missing or malformed")
    need("commit", COMMIT)
    need("release_id", RELEASE_ID)
    need("images.frontend", IMAGE)
    need("images.backend", IMAGE)
    need("baseline.commit", COMMIT)
    need("baseline.images.frontend", IMAGE)
    need("baseline.images.backend", IMAGE)
    need("baseline.revision", REVISION)
    need("baseline.image_head", REVISION)
    need("schema.target_revision", REVISION)
    need("schema.evidence_digest", DIGEST)
    need("compose_digest", DIGEST)
    need("frontend_config_version", DIGEST)
    need("platform", PLATFORM)
    need("workflow.run", re.compile(r"[0-9]{1,20}"))
    for name in ("frontend", "backend"):
        if not manifest["images"][name].startswith(f"{IMAGE_PREFIX}{name}@"):
            raise ManifestError(f"Manifest image {name} is not from this repository's registry")
    workflow = manifest["workflow"]
    if workflow.get("repository") != REPOSITORY or workflow.get("ref") != "refs/heads/main":
        raise ManifestError("Manifest was not produced from this repository's main branch")
    if manifest.get("results") != {"ci": "success", "images": "success"}:
        raise ManifestError("Manifest does not record passing CI and image checks")
    if manifest["release_id"] != release_id(sequence, manifest["commit"]):
        raise ManifestError("Manifest release_id does not match its sequence and commit")
    pending = manifest["schema"].get("pending")
    if not isinstance(pending, list) or not all(isinstance(p, str) and REVISION.fullmatch(p) for p in pending):
        raise ManifestError("Manifest field schema.pending is missing or malformed")
    # No pending migration means the schema does not move, and the other way round.
    if bool(pending) == (manifest["schema"]["target_revision"] == manifest["baseline"]["revision"]):
        raise ManifestError("Manifest pending migrations do not match its target revision")
    checks = manifest.get("checks")
    missing = [name for name in CHECKS + (MIGRATION_CHECKS if pending else ())
               if not isinstance(checks, list) or name not in checks]
    if missing:
        raise ManifestError("Manifest is missing compatibility checks: " + ", ".join(missing))
    return manifest


def load(data: bytes, expected_digest: str) -> dict:
    if sha256(data) != expected_digest:
        raise ManifestError("Manifest does not match the digest the workflow sent")
    try:
        parsed = json.loads(data)
    except ValueError:
        raise ManifestError("Manifest is not valid JSON") from None
    return validate(parsed)
