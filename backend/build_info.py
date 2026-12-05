"""Build identity is baked into the image, never inferred from a caller-controlled environment."""
from pathlib import Path
import re

BUILD_FILE = Path("/opt/benchq/build-sha")


def build_commit() -> str:
    try:
        value = BUILD_FILE.read_text(encoding="ascii").strip()
    except FileNotFoundError:
        return "unknown"  # local development / pre-bootstrap images
    if value == "unknown" or re.fullmatch(r"[0-9a-f]{40}", value):
        return value
    raise RuntimeError("Invalid baked build identity")
