"""The release steps that talk to AWS: server commands, runtime configuration, and the manifest.

    python3 -m operations.release.publish server-status --out status.json
    python3 -m operations.release.publish config
    python3 -m operations.release.publish manifest --evidence … --frontend-image … --backend-image … --out …
    python3 -m operations.release.publish deploy --manifest … --config-version N
    python3 -m operations.release.publish refresh-config --config-version N

Settings come from the environment: BENCHQ_INSTANCE_ID, BENCHQ_RELEASE_BUCKET, BENCHQ_CONFIG_PARAMETER.
Secret values are passed to AWS in a private file, never on a command line, and never printed.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from operations.deployer import envfile, manifest as manifests

SETTINGS = Path(__file__).with_name("backend-settings.json")
# Above the deployer's own limits, so a running deployment is never abandoned by the workflow first.
COMMAND_SECONDS = 7200


def required_env(name: str) -> str:
    value = os.environ.get(name, "")
    if not value:
        raise SystemExit(f"::error::{name} is not set")
    return value


def aws(*args: str) -> str:
    result = subprocess.run(["aws", *args, "--output", "json"], capture_output=True, text=True, timeout=300)
    if result.returncode:
        raise SystemExit(f"::error::aws {args[0]} {args[1]} failed (exit {result.returncode})")
    return result.stdout


def runtime_config(env: dict) -> str:
    """The backend's env file from the listed settings only. Refuses an incomplete one."""
    names = json.loads(SETTINGS.read_text())
    missing = [name for name in names["required"] if not env.get(name)]
    if missing:
        raise SystemExit("::error::Missing required settings: " + ", ".join(missing))
    return envfile.render({name: env[name] for name in names["required"] + names["optional"] if env.get(name)})


def put_config(env: dict) -> int:
    text = runtime_config(env)
    if len(text.encode()) > 8192:
        raise SystemExit("::error::The runtime configuration is larger than one parameter can hold")
    with tempfile.TemporaryDirectory() as directory:
        request = Path(directory) / "request.json"
        envfile.write_private(request, json.dumps({
            "Name": required_env("BENCHQ_CONFIG_PARAMETER"), "Value": text, "Type": "SecureString",
            "Tier": "Intelligent-Tiering", "Overwrite": True}))
        return json.loads(aws("ssm", "put-parameter", "--cli-input-json", f"file://{request}"))["Version"]


def server(document: str, parameters: dict[str, str]) -> tuple[int, str]:
    """Run one of the restricted SSM documents and wait for it. Returns its exit code and output."""
    instance = required_env("BENCHQ_INSTANCE_ID")
    arguments = ["ssm", "send-command", "--document-name", document, "--instance-ids", instance]
    if parameters:
        arguments += ["--parameters", json.dumps({name: [value] for name, value in parameters.items()})]
    command = json.loads(aws(*arguments))["Command"]["CommandId"]
    deadline = time.monotonic() + COMMAND_SECONDS
    while time.monotonic() < deadline:
        time.sleep(5)
        result = subprocess.run(["aws", "ssm", "get-command-invocation", "--command-id", command,
                                 "--instance-id", instance, "--output", "json"],
                                capture_output=True, text=True, timeout=60)
        if result.returncode:
            continue  # not registered yet, or a passing API error; the server keeps going either way
        found = json.loads(result.stdout)
        if found["Status"] not in ("Pending", "InProgress", "Delayed"):
            output = found.get("StandardOutputContent", "").strip()
            code = found.get("ResponseCode", 1)
            if found["Status"] != "Success":
                code = code or 1
            if code:  # a successful command's warnings must not end up in the status JSON
                output = (output + "\n" + found.get("StandardErrorContent", "")).strip()
            return code, output
    raise SystemExit(f"::error::No result for server command {command}: check the server before releasing again")


def build_manifest(evidence: dict, sequence: int, frontend: str, backend: str, frontend_config: str,
                   image_head: str) -> dict:
    commit = evidence["candidate_commit"]
    return manifests.validate({
        "version": manifests.VERSION,
        "sequence": sequence,
        "commit": commit,
        "release_id": manifests.release_id(sequence, commit),
        "images": {"frontend": frontend, "backend": backend},
        "baseline": {"commit": evidence["baseline_commit"], "images": evidence["baseline_images"],
                     "revision": evidence["baseline_revision"], "image_head": image_head},
        "schema": {"target_revision": evidence["target_revision"], "pending": evidence["pending"],
                   "evidence_digest": manifests.sha256(manifests.dumps(evidence))},
        "compose_digest": manifests.compose_digest(),
        "frontend_config_version": manifests.sha256(frontend_config.encode()),
        "platform": evidence["platform"],
        "workflow": {"run": os.environ.get("GITHUB_RUN_ID", ""), "repository": os.environ.get("GITHUB_REPOSITORY", ""),
                     "ref": os.environ.get("GITHUB_REF", "")},
        "results": {"ci": os.environ.get("CI_RESULT", ""), "images": os.environ.get("IMAGES_RESULT", "")},
        "checks": evidence["checks"],
    })


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("server-status").add_argument("--out", required=True)
    commands.add_parser("config")
    manifest = commands.add_parser("manifest")
    for name in ("evidence", "status", "frontend-image", "backend-image", "out"):
        manifest.add_argument(f"--{name}", required=True)
    manifest.add_argument("--sequence", type=int, required=True)
    deploy = commands.add_parser("deploy")
    deploy.add_argument("--manifest", required=True)
    deploy.add_argument("--config-version", type=int, required=True)
    commands.add_parser("refresh-config").add_argument("--config-version", type=int, required=True)
    args = parser.parse_args(argv)

    if args.command == "server-status":
        code, output = server("BenchQ-Status", {})
        if code:
            print(f"::error::The server status could not be read (exit {code})", file=sys.stderr)
            return 1
        Path(args.out).write_text(json.dumps(json.loads(output), indent=2) + "\n")
        return 0
    if args.command == "config":
        version = put_config(dict(os.environ))
        print(version)
        return 0
    if args.command == "manifest":
        status = json.loads(Path(args.status).read_text())
        frontend_config = json.dumps({name: os.environ.get(name, "") for name in
                                      ("NEXT_PUBLIC_LIVE_MODULES", "NEXT_PUBLIC_MOCK_DELAY_MS")}, sort_keys=True)
        built = build_manifest(json.loads(Path(args.evidence).read_text()), args.sequence, args.frontend_image,
                               args.backend_image, frontend_config, status["state"]["image_head"])
        Path(args.out).write_bytes(manifests.dumps(built))
        print(built["release_id"])
        return 0
    if args.command == "deploy":
        data = Path(args.manifest).read_bytes()
        release = manifests.load(data, manifests.sha256(data))
        aws("s3api", "put-object", "--bucket", required_env("BENCHQ_RELEASE_BUCKET"),
            "--key", f"releases/{release['release_id']}/manifest.json", "--body", args.manifest,
            "--server-side-encryption", "AES256")
        code, output = server("BenchQ-Deploy", {
            "release": release["release_id"], "manifestSha256": manifests.sha256(data),
            "configVersion": str(args.config_version)})
    else:
        code, output = server("BenchQ-RefreshConfig", {"configVersion": str(args.config_version)})
    print(output)  # the deployer prints release ids, step names and revisions only
    return code


if __name__ == "__main__":
    sys.exit(main())
