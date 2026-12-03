"""Release inputs that must stay in step, and delivery of configuration values through Compose itself."""
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest import mock

from operations.deployer import envfile
from operations.release import compatibility, publish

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

    def test_publishing_and_deploying_are_off_unless_switched_on(self):
        self.assertIn("vars.BENCHQ_PUBLISH_ENABLED == 'true'", WORKFLOW)
        self.assertEqual(WORKFLOW.count("vars.BENCHQ_DEPLOY_ENABLED == 'true'"), 3)
        self.assertNotIn("cancel-in-progress: true", WORKFLOW)

    def test_an_incomplete_configuration_is_refused(self):
        complete = {name: "value" for name in SETTINGS["required"]}
        self.assertNotIn("UNLISTED", publish.runtime_config(dict(complete, UNLISTED="x")))
        with self.assertRaisesRegex(SystemExit, "DATABASE_URL"):
            publish.runtime_config(dict(complete, DATABASE_URL=""))

    def test_a_migration_needs_a_review_with_a_reason(self):
        approvals = {"0037": {"backward_compatible": True, "reason": "adds a nullable column"},
                     "0038": {"backward_compatible": True}, "0039": {"backward_compatible": "yes", "reason": "r"}}
        self.assertEqual(compatibility.unapproved(["0037", "0038", "0039", "0040"], approvals),
                         ["0038", "0039", "0040"])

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
