"""Release inputs that must stay in step, and delivery of configuration values through Compose itself."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest
from unittest import mock

from operations.deployer import envfile
from operations.release import compatibility, live_modules, publish

ROOT = Path(__file__).resolve().parents[2]
SETTINGS = json.loads((ROOT / "operations/release/backend-settings.json").read_text())
WORKFLOW = (ROOT / ".github/workflows/release.yml").read_text()


class ReleaseTests(unittest.TestCase):
    def test_every_documented_backend_setting_is_delivered_or_deliberately_not(self):
        documented = set(re.findall(r"^#? ?([A-Z][A-Z0-9_]+)=", (ROOT / "backend/.env.example").read_text(), re.M))
        known = set(SETTINGS["required"] + SETTINGS["optional"] + SETTINGS["not_delivered"])
        self.assertEqual(sorted(documented - known), [])

    def test_the_workflow_maps_each_delivered_setting_from_the_right_store(self):
        for name in SETTINGS["required"] + SETTINGS["optional"]:
            store = "secrets" if name in SETTINGS["secret"] else "vars"
            with self.subTest(name):
                # Both jobs that write configuration: deploy and refresh-config.
                self.assertEqual(WORKFLOW.count(f"{name}: ${{{{ {store}.{name} }}}}"), 2)

    def test_aws_credentials_outlast_the_longest_job_that_uses_them(self):
        seconds = [int(value) for value in re.findall(r"role-duration-seconds: (\d+)", WORKFLOW)]
        self.assertEqual(len(seconds), WORKFLOW.count("aws-actions/configure-aws-credentials@"))
        longest = max(int(value) for value in re.findall(r"timeout-minutes: (\d+)", WORKFLOW))
        self.assertGreater(min(seconds), longest * 60)

    def test_a_misspelt_or_unset_module_list_stops_the_build(self):
        for good in ("none", "inbox", " applications , inbox "):
            self.assertEqual(live_modules.problem(good), "", good)
        for bad in ("", ",", "inbx", "applications inbox", "inbox,none", "Inbox", "candidates"):
            self.assertIn("NEXT_PUBLIC_LIVE_MODULES", live_modules.problem(bad), bad)
        self.assertIn("python3 -m operations.release.live_modules", WORKFLOW)

    def test_publishing_and_deploying_are_off_unless_switched_on(self):
        self.assertIn("vars.BENCHQ_PUBLISH_ENABLED == 'true'", WORKFLOW)
        self.assertEqual(WORKFLOW.count("vars.BENCHQ_DEPLOY_ENABLED == 'true'"), 3)
        self.assertNotIn("cancel-in-progress: true", WORKFLOW)

    def test_a_release_gets_every_output_ci_declares(self):
        # release.yml calls ci.yml on a push: its change detection must still say what to run, shard list included.
        job = (ROOT / ".github/workflows/ci.yml").read_text().split("\n  changes:\n")[1].split("\n  frontend:\n")[0]
        declared = set(re.findall(r"^      ([a-z-]+): \$\{\{ steps\.paths", job, re.M))
        script = textwrap.dedent(job.split("        run: |\n")[1])
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "output"
            subprocess.run(["bash", "-euo", "pipefail", "-c", script], check=True,
                           env=dict(os.environ, GITHUB_EVENT_NAME="push", GITHUB_OUTPUT=str(output)))
            values = dict(line.split("=", 1) for line in output.read_text().splitlines())
        self.assertEqual(set(values), declared)
        self.assertEqual(json.loads(values.pop("backend-shards")), list(range(12)))
        self.assertEqual(set(values.values()), {"true"})

    def test_an_incomplete_configuration_is_refused(self):
        complete = {name: "value" for name in SETTINGS["required"]}
        self.assertNotIn("UNLISTED", publish.runtime_config(dict(complete, UNLISTED="x")))
        with self.assertRaisesRegex(SystemExit, "DATABASE_URL"):
            publish.runtime_config(dict(complete, DATABASE_URL=""))

    def test_a_migration_needs_a_review_with_a_reason_and_its_own_check(self):
        ok = {"backward_compatible": True, "reason": "adds a nullable column", "check": "m0037.py"}
        approvals = {"0037": ok, "0038": dict(ok, reason=""), "0039": dict(ok, backward_compatible="yes"),
                     "0041": dict(ok, check="absent.py"), "0042": dict(ok, check="../m0037.py"),
                     "0043": dict(ok, check="business.py")}
        with tempfile.TemporaryDirectory() as directory:
            for name in ("m0037.py", "business.py"):
                (Path(directory) / name).write_text("")
            with mock.patch.object(compatibility, "CHECKS", Path(directory)):
                refused = compatibility.unapproved(sorted([*approvals, "0040"]), approvals)
        self.assertEqual(refused, ["0038", "0039", "0040", "0041", "0042", "0043"])

    def test_a_warning_on_a_successful_command_stays_out_of_the_status_json(self):
        answers = {"send-command": {"Command": {"CommandId": "c1"}},
                   "get-command-invocation": {"Status": "Success", "ResponseCode": 0,
                                              "StandardOutputContent": "{}", "StandardErrorContent": "warning"}}

        def run(args, **kwargs):
            return subprocess.CompletedProcess(args, 0, stdout=json.dumps(answers[args[2]]), stderr="")

        with mock.patch.dict("os.environ", {"BENCHQ_INSTANCE_ID": "i-test"}), \
                mock.patch.object(publish.subprocess, "run", run), mock.patch.object(publish.time, "sleep"):
            self.assertEqual(publish.server("BenchQ-Status", {}), (0, "{}"))

    def test_compose_delivers_each_value_exactly(self):
        values = {"DOLLAR": "pa$$ ${HOME} $x", "QUOTES": "it's \"quoted\"", "HASH": "a # b",
                  "LINES": "first\nsecond", "PADDED": "  spaced  ", "URL": "postgresql://u:p%40w@db:5432/x?a=1&b=2"}
        with tempfile.TemporaryDirectory() as directory:
            env_file = Path(directory) / "backend.env"
            envfile.write_private(env_file, envfile.render(values))
            compose = Path(directory) / "compose.json"
            compose.write_text(json.dumps({"services": {"probe": {"image": "probe", "env_file": [str(env_file)]}}}))
            result = subprocess.run(["docker", "compose", "-f", str(compose), "config", "--format", "json"],
                                    capture_output=True, text=True, check=True)
        delivered = json.loads(result.stdout)["services"]["probe"]["environment"]
        # `config` writes a literal dollar as $$ so its output can be read again.
        self.assertEqual({name: value.replace("$$", "$") for name, value in delivered.items()}, values)


if __name__ == "__main__":
    unittest.main()
