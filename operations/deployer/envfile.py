"""Write and read Compose env files so a value arrives in the container exactly as it was typed.

Single quotes are Compose's literal form: no `$` interpolation, no escapes except a quoted quote. Errors name
settings, never values.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import tempfile

NAME = re.compile(r"[A-Z][A-Z0-9_]*")


def quote(name: str, value: str) -> str:
    if "\x00" in value or "\r" in value:
        raise ValueError(f"{name}: control characters cannot be delivered")
    # A backslash before a quote (or at the end) would be read as an escaped quote.
    if value.endswith("\\") or "\\'" in value:
        raise ValueError(f"{name}: a backslash before a quote or at the end cannot be delivered")
    return "'" + value.replace("'", "\\'") + "'"


def render(values: dict[str, str]) -> str:
    lines = []
    for name, value in values.items():
        if not NAME.fullmatch(name):
            raise ValueError("A setting name is malformed")
        lines.append(f"{name}={quote(name, value)}\n")
    return "".join(lines)


def parse(text: str) -> dict[str, str]:
    """Read what `render` wrote, plus the plain KEY=value lines a person types into the server's static file."""
    values: dict[str, str] = {}
    index = 0
    pattern = re.compile(r"[ \t]*(?:#[^\n]*|([A-Z][A-Z0-9_]*)=(?:'((?:\\'|[^'])*)'|([^\n]*)))?[ \t]*(?:\n|$)")
    while index < len(text):
        found = pattern.match(text, index)
        if not found or found.end() == index:
            raise ValueError(f"Unreadable env file near line {text.count(chr(10), 0, index) + 1}")
        if found.group(1):
            quoted = found.group(2)
            values[found.group(1)] = quoted.replace("\\'", "'") if quoted is not None else found.group(3).strip()
        index = found.end()
    return values


def write_private(path: Path, text: str) -> None:
    """Atomic, owner-only. A failure leaves the previous file in place."""
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=".benchq-")
    try:
        os.fchmod(handle, 0o600)
        with os.fdopen(handle, "w", encoding="utf-8") as output:
            output.write(text)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)
