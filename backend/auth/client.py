"""Which BenchQ app sent the request: the website, or the Chrome extension, which sends `X-BenchQ-Client: extension`
(extension/src/api.ts). Activity names an extension action's actor "Name (Extension)" (backend/auth/ledger.py).

The header is the extension's own word for itself, not proof of anything: it labels an entry and grants nothing.
`backend/request_log.py` sets it for each request, before any route runs.
"""
import contextvars

HEADER = b"x-benchq-client"
EXTENSION = "extension"

client: contextvars.ContextVar[str | None] = contextvars.ContextVar("benchq_client", default=None)


def from_scope(scope) -> str | None:
    """`EXTENSION` when the request says it came from the extension, else None (the website, or anything else)."""
    for name, value in scope.get("headers") or []:
        if name == HEADER:
            return EXTENSION if value.decode("latin-1").strip().lower() == EXTENSION else None
    return None


def is_extension() -> bool:
    return client.get() == EXTENSION
