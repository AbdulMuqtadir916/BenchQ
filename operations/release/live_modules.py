"""Refuse a NEXT_PUBLIC_LIVE_MODULES the app would not read as intended: an unknown name leaves that module on mocks.

    python3 -m operations.release.live_modules      reads the variable; `none` means no optional module is live
"""
import os
from pathlib import Path
import re
import sys

CONFIG = Path(__file__).resolve().parents[2] / "src/lib/api/config.ts"


def known_modules() -> set[str]:
    union = re.search(r"export type ApiModule =([^;]+);", CONFIG.read_text(encoding="utf-8"))
    return set(re.findall(r'"([^"]+)"', union.group(1))) if union else set()


def problem(value: str) -> str:
    """Empty when the value is usable. Split and trimmed the way src/lib/api/config.ts does it."""
    if value.strip() == "none":
        return ""
    names = [name.strip() for name in value.split(",") if name.strip()]
    known = known_modules()
    if not known:
        return "The module names could not be read from src/lib/api/config.ts"
    unknown = [name for name in names if name not in known]
    if names and not unknown:
        return ""
    found = f"unknown: {', '.join(unknown)}" if unknown else "it is not set"
    return f"NEXT_PUBLIC_LIVE_MODULES must be `none` or a comma separated list of {', '.join(sorted(known))} ({found})"


if __name__ == "__main__":
    message = problem(os.environ.get("NEXT_PUBLIC_LIVE_MODULES", ""))
    if message:
        sys.exit(f"::error::{message}")
