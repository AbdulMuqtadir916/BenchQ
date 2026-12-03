"""Check the nginx maintenance include against an isolated proxy; preserve the host's actual TLS config."""
from pathlib import Path
from http.client import HTTPException
import subprocess
import tempfile
import time
import unittest
from urllib.error import HTTPError, URLError
from urllib.request import urlopen
import uuid

SNIPPET = Path(__file__).resolve().parents[1] / "nginx" / "maintenance.conf"


class MaintenanceProxy(unittest.TestCase):
    def test_marker_blocks_traffic_and_survives_proxy_restart(self):
        name = "benchq-proxy-check-" + uuid.uuid4().hex[:10]
        with tempfile.TemporaryDirectory(prefix="benchq-proxy-") as folder:
            root = Path(folder)
            root.chmod(0o755)  # nginx's unprivileged worker must be able to stat the control marker
            ready = root / "ready"
            ready.touch()
            ready.chmod(0o644)
            configuration = root / "nginx.conf"
            configuration.write_text(
                "user nginx;\nevents {}\nhttp { server { listen 8080; "
                "include /etc/nginx/benchq-maintenance.conf; "
                'location / { return 200 "ready"; } } }\n'
            )
            command = ["docker", "run", "--detach", "--name", name,
                       "--publish", "127.0.0.1::8080",
                       "--mount", f"type=bind,source={configuration},target=/etc/nginx/nginx.conf,readonly",
                       "--mount", f"type=bind,source={SNIPPET},target=/etc/nginx/benchq-maintenance.conf,readonly",
                       "--mount", f"type=bind,source={root},target=/var/lib/benchq-maintenance,readonly",
                       "nginx:stable-alpine"]
            try:
                subprocess.run(command, check=True, capture_output=True, text=True, timeout=120)
                port = subprocess.check_output(["docker", "port", name, "8080/tcp"], text=True).strip().split(":")[-1]
                address = f"http://127.0.0.1:{port}/"

                def status():
                    for _ in range(30):
                        try:
                            with urlopen(address, timeout=5) as response:
                                return response.status
                        except HTTPError as error:
                            code = error.code
                            error.close()
                            return code
                        except (URLError, HTTPException, TimeoutError, ConnectionError):
                            time.sleep(0.2)
                    self.fail("Isolated nginx did not answer")

                def wait_for_status(expected):
                    # Docker Desktop's shared filesystem can propagate host marker changes asynchronously.
                    deadline = time.monotonic() + 10
                    while True:
                        actual = status()
                        if actual == expected:
                            return
                        if time.monotonic() >= deadline:
                            self.fail(f"Expected HTTP {expected}, got {actual}")
                        time.sleep(0.2)

                wait_for_status(200)
                marker = root / "active"
                marker.touch()
                marker.chmod(0o644)
                wait_for_status(503)
                subprocess.run(["docker", "restart", name], check=True, capture_output=True, timeout=30)
                # Docker can allocate a different host port when a randomly published port restarts.
                port = subprocess.check_output(["docker", "port", name, "8080/tcp"], text=True).strip().split(":")[-1]
                address = f"http://127.0.0.1:{port}/"
                wait_for_status(503)
                marker.unlink()
                wait_for_status(200)
                # Missing/inaccessible control state must fail closed, not bypass maintenance.
                ready.unlink()
                wait_for_status(503)
                ready.touch()
                ready.chmod(0o644)
                wait_for_status(200)
            finally:
                subprocess.run(["docker", "rm", "--force", name], capture_output=True, timeout=30)


if __name__ == "__main__":
    unittest.main()
