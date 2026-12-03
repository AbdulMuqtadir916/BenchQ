"""Slack alerts. Messages carry release ids, step names and revisions only: never command output or settings."""
from __future__ import annotations

import json
import sys
from urllib.request import Request, urlopen


def send(webhook: str, message: str) -> bool:
    """True when Slack accepted it. Never raises: an alert must not change what a deployment does next."""
    if not webhook.startswith("https://"):
        print("Alert not sent: no webhook is configured", file=sys.stderr)
        return False
    try:
        request = Request(webhook, data=json.dumps({"text": message}).encode(),
                          headers={"Content-Type": "application/json"})
        with urlopen(request, timeout=10) as response:
            return 200 <= response.status < 300
    except Exception as failed:  # the webhook address is a secret, so only the error's type is printed
        print(f"Alert not sent: {type(failed).__name__}", file=sys.stderr)
        return False
