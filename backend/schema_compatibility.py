"""A deployer-issued exception for one tested image/schema pair; strict head checking is the default.

The root-only, read-only mounted proof is produced AFTER compatibility tests by the trusted deployer.
The deployer must verify its image digest/provenance; a container cannot discover its own registry digest.
This is not an automatic inference that an unknown migration is safe.
"""
import json
import os
from pathlib import Path
import re
import stat

from backend.build_info import build_commit


def permits_schema(image_head: str, database_revision: str | None) -> bool:
    location = os.environ.get("BENCHQ_SCHEMA_COMPATIBILITY_FILE", "")
    if not location or not database_revision:
        return False
    path = Path(location)
    try:
        info = path.lstat()
        if (not path.is_absolute() or not stat.S_ISREG(info.st_mode) or info.st_uid != 0
                or info.st_mode & 0o077 or info.st_size > 8192):
            return False
        record = json.loads(path.read_text(encoding="utf-8"))
        digest = os.environ.get("BENCHQ_IMAGE_DIGEST", "")
        commit = build_commit()
        return (
            isinstance(record, dict)
            and type(record.get("version")) is int and record["version"] == 1
            and commit != "unknown"
            and bool(re.fullmatch(r"sha256:[0-9a-f]{64}", digest))
            and os.environ.get("BENCHQ_MIGRATION_OWNER") == "deployer"
            and record.get("image_digest") == digest
            and record.get("image_commit") == commit
            and record.get("image_schema_revision") == image_head
            and record.get("database_revision") == database_revision
            and bool(re.fullmatch(r"sha256:[0-9a-f]{64}", str(record.get("evidence_digest", ""))))
        )
    except (OSError, ValueError, UnicodeError, RuntimeError):
        return False
