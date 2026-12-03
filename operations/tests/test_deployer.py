"""The deployer's decisions, run against a fake server: what it does on each failure, and what it leaves behind."""
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest

from operations.deployer import alert, deploy, envfile, manifest as manifests
from operations.deployer.host import CommandFailed, CommandTimedOut, Host

OLD, NEW = "a" * 40, "b" * 40


def images(letter):
    return {name: f"{manifests.IMAGE_PREFIX}{name}@sha256:{letter * 64}" for name in ("frontend", "backend")}


class FakeHost:
    def __init__(self, test):
        self.test = test
        self.calls, self.alerts = [], []
        self.revision_value = "0036"
        self.counts_value = "users|3"
        self.failures = set()  # step names that fail
        self.migrates_to = "0037"
        self.running = None  # (commit, mode) of the started release
        self.release = b""
        self.sessions = 0
        self.container_removable = True
        self.free = 10 ** 12
        self.present = set()  # images already on disk
        self.stoppable = True
        self.restarting = False
        self.disk_images, self.removed = [], []

    def _maybe_fail(self, step):
        self.calls.append(step)
        if step in self.failures:
            raise CommandFailed(f"{step} failed (exit 1)")

    def download(self, key, path):
        self._maybe_fail("download " + key.split("/")[0])
        data = self.release if key.startswith("releases/") else self.dumped
        Path(path).write_bytes(data)

    def upload(self, path, key):
        self._maybe_fail("upload")

    def parameter(self, version):
        return "DATABASE_URL='postgresql://x'\nAI_SETTINGS_ENCRYPTION_KEY='k'"

    def pull(self, image):
        self._maybe_fail("pull")

    def postgres_major(self, image):
        return 16

    def validate_compose(self, env_file):
        self._maybe_fail("validate")

    def compose(self, env_file, *args, **kwargs):
        env = envfile.parse(Path(env_file).read_text())
        if "migrate" in args:
            if "migrate" not in self.failures:
                self.revision_value = self.migrates_to
            self._maybe_fail("migrate")
        elif args[0] == "up":
            commit = NEW if env["BACKEND_IMAGE"] == images("2")["backend"] else OLD
            mode = "validation" if env["BENCHQ_VALIDATION_MODE"] == "true" else "serving"
            self._maybe_fail(f"start {commit[0]} {mode}")
            self.running = (commit, mode)
        elif args[0] == "stop":
            self._maybe_fail("stop")
            if self.stoppable:
                self.running = None
        elif args[0] == "run":
            self._maybe_fail("check_config")
        elif args[0] == "ps":
            if "--status" not in args:
                return "container1"
            looping = "container2" if self.restarting and "restarting" in args else ""
            return looping if self.running is None else "container1"
        return ""

    def revision(self, env_file):
        self._maybe_fail("revision")
        return self.revision_value

    def counts(self, env_file):
        return self.counts_value

    def other_sessions(self, env_file):
        return self.sessions

    def remove_container(self, name):
        self.calls.append("remove " + name.rsplit("-", 2)[0])
        return self.container_removable

    def database_bytes(self, env_file):
        return 1000

    def dump(self, env_file, path):
        self._maybe_fail("dump")
        self.dumped = b"dump"
        Path(path).write_bytes(self.dumped)

    def restore_check(self, image, path, name):
        self._maybe_fail("restore")
        return "0036", self.counts_value

    def free_bytes(self, path):
        return self.free

    def has_image(self, image):
        return image in self.present

    def local_images(self, repository):
        return [image for image in self.disk_images if image.startswith(repository + "@")]

    def remove_image(self, image):
        self._maybe_fail("remove image")
        self.removed.append(image)

    def image_roots(self):
        return [Path("/docker")]

    def http(self, url):
        if url.startswith("https://") and (self.test.maintenance / "active").exists():
            return 503, {}
        if self.running is None:
            return 502, {}
        commit, mode = self.running
        if url.endswith("/api/auth/me"):
            return (503 if mode == "validation" else 401), {}
        return 200, {"commit": commit, "mode": mode}

    def wait(self, seconds):
        pass

    def alert(self, message):
        self.alerts.append(message)


class DeployerTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name)
        self.root, self.maintenance, self.records = base / "state", base / "maintenance", base / "records"
        for directory in (self.root, self.maintenance, self.records):
            directory.mkdir()
        (self.maintenance / "ready").touch()
        self.host = FakeHost(self)
        self.settings = {"BENCHQ_PLATFORM": "linux/amd64", "BENCHQ_PUBLIC_URL": "https://app.example.test", "POSTGRES_IMAGE": "postgres:16@sha256:x",
                         "DEPLOYMENT_STATE_DIR": str(self.records)}
        self.deployer = deploy.Deployer(self.host, self.settings, self.root, self.maintenance)
        state = {"commit": OLD, "sequence": 1, "images": images("1"), "image_head": "0036", "revision": "0036",
                 "config_version": 1, "compatibility": None, "release_id": manifests.release_id(1, OLD)}
        self.deployer._write("state.json", state)

    def release(self, pending=("0037",), sequence=2, **changes):
        value = {
            "version": 1, "sequence": sequence, "commit": NEW, "release_id": manifests.release_id(sequence, NEW),
            "images": images("2"), "compose_digest": manifests.compose_digest(),
            "frontend_config_version": "sha256:" + "c" * 64,
            "platform": "linux/amd64", "results": {"ci": "success", "images": "success"},
            "workflow": {"run": "1", "repository": manifests.REPOSITORY, "ref": "refs/heads/main"},
            "checks": list(manifests.CHECKS + (manifests.MIGRATION_CHECKS if pending else ())),
            "baseline": {"commit": OLD, "images": images("1"), "revision": "0036", "image_head": "0036"},
            "schema": {"target_revision": "0037" if pending else "0036", "pending": list(pending),
                       "evidence_digest": "sha256:" + "e" * 64},
        }
        value.update(changes)
        self.host.release = manifests.dumps(value)
        return value

    def run_deploy(self, value):
        return self.deployer.run(lambda: self.deployer.deploy(
            value["release_id"], manifests.sha256(self.host.release), 2), label="deploy")

    def state(self):
        return json.loads((self.root / "state.json").read_text())

    def journal(self):
        return json.loads((self.root / "journal.json").read_text())

    def maintained(self):
        return (self.maintenance / "active").exists()

    def test_success_with_a_migration_backs_up_first_and_records_the_release(self):
        self.assertEqual(self.run_deploy(self.release()), 0)
        order = [c for c in self.host.calls if c in ("dump", "upload", "restore", "migrate", "start b validation",
                                                     "start b serving")]
        self.assertEqual(order, ["dump", "upload", "restore", "migrate", "start b validation", "start b serving"])
        self.assertEqual((self.state()["commit"], self.state()["revision"]), (NEW, "0037"))
        self.assertFalse(self.maintained())
        self.assertIn("deployed", self.host.alerts[-1])

    def test_a_release_without_migrations_takes_no_backup(self):
        self.assertEqual(self.run_deploy(self.release(pending=())), 0)
        self.assertNotIn("dump", self.host.calls)
        self.assertNotIn("migrate", self.host.calls)

    def test_failures_before_maintenance_stop_nothing(self):
        for step in ("pull", "validate", "check_config"):
            with self.subTest(step):
                self.host.failures = {step}
                self.assertEqual(self.run_deploy(self.release()), 1)
                self.assertIn(f"{step} failed", self.host.alerts[-1])
                self.assertNotIn("stop", self.host.calls)
                self.assertFalse(self.maintained())
        self.host.failures = set()
        self.assertEqual(self.run_deploy(self.release()), 0)  # a failure before maintenance can be retried

    def test_an_unverified_backup_never_migrates(self):
        for step in ("dump", "upload", "restore"):
            with self.subTest(step):
                self.host.failures = {step}
                self.setUp_state_attempted()
                self.assertEqual(self.run_deploy(self.release()), 1)
                self.assertNotIn("migrate", self.host.calls)
                self.assertEqual(self.host.running, (OLD, "serving"))
                self.assertFalse(self.maintained())

    def setUp_state_attempted(self):
        state = self.state()
        state["attempted"] = 0
        self.deployer._write("state.json", state)

    def test_a_failed_migration_blocks_even_when_revision_and_row_counts_are_unchanged(self):
        # An autocommit block can have committed an UPDATE that neither of those shows.
        self.host.failures = {"migrate"}
        self.assertEqual(self.run_deploy(self.release()), 2)
        self.assertEqual((self.host.revision_value, self.host.counts_value), ("0036", "users|3"))
        self.assertTrue(self.maintained())
        self.assertIsNone(self.host.running)
        self.assertEqual(self.journal()["status"], "blocked")

    def fail_writing(self, name, when=lambda value: True):
        original = self.deployer._write

        def write(target, value):
            if target == name and when(value):
                raise OSError("No space left on device")
            original(target, value)

        self.deployer._write = write

    def test_a_record_that_cannot_be_written_after_activation_stops_the_api_and_worker(self):
        for name, when in (("state.json", lambda value: value.get("commit") == NEW),
                           ("journal.json", lambda value: value["status"] == "done")):
            with self.subTest(name):
                self.setUp()
                self.fail_writing(name, when)
                self.assertEqual(self.run_deploy(self.release()), 2)
                self.assertIsNone(self.host.running)
                self.assertTrue(self.maintained())
                self.assertIn("BLOCKED at step activating", self.host.alerts[-1])
                self.assertNotIn("may still be running", self.host.alerts[-1])

    def test_services_that_will_not_stop_are_reported(self):
        self.fail_writing("state.json", lambda value: value.get("commit") == NEW)
        self.host.stoppable = False
        self.assertEqual(self.run_deploy(self.release()), 2)
        self.assertIn("may still be running", self.host.alerts[-1])

    def put_images_on_disk(self):
        self.host.disk_images = [image for letter in "0123" for image in images(letter).values()]
        self.host.disk_images.append("ghcr.io/else/other@sha256:" + "9" * 64)

    def test_a_successful_release_keeps_its_images_and_the_previous_pair_only(self):
        self.put_images_on_disk()
        self.assertEqual(self.run_deploy(self.release()), 0)
        older = set(images("0").values()) | set(images("3").values())
        self.assertEqual(set(self.host.removed), older)  # 1 is the previous pair, 2 is serving

    def test_nothing_is_removed_when_a_release_does_not_succeed(self):
        for failure in ("pull", "start b validation", "migrate"):
            with self.subTest(failure):
                self.setUp()
                self.put_images_on_disk()
                self.host.failures = {failure}
                self.assertNotEqual(self.run_deploy(self.release()), 0)
                self.assertEqual(self.host.removed, [])

    def test_a_failed_cleanup_does_not_fail_the_release(self):
        self.put_images_on_disk()
        self.host.failures = {"remove image"}
        self.assertEqual(self.run_deploy(self.release()), 0)
        self.assertIn("4 old image(s) could not be removed", self.host.alerts[-1])
        self.assertEqual(self.state()["commit"], NEW)

    def test_a_service_stuck_restarting_is_reported_as_possibly_running(self):
        self.fail_writing("state.json", lambda value: value.get("commit") == NEW)
        self.host.restarting = True
        self.assertEqual(self.run_deploy(self.release()), 2)
        self.assertIn("may still be running", self.host.alerts[-1])

    def test_a_configuration_refresh_also_keeps_the_previous_pair(self):
        self.assertEqual(self.run_deploy(self.release()), 0)
        self.put_images_on_disk()
        self.assertEqual(self.deployer.run(lambda: self.deployer.refresh_config(3), label="refresh-config"), 0)
        self.assertEqual(set(self.host.removed), set(images("0").values()) | set(images("3").values()))

    def test_a_full_disk_holds_before_anything_is_pulled(self):
        self.host.free = 10 * 1024 ** 3  # enough for the backup, not for two incoming images as well
        self.assertEqual(self.run_deploy(self.release()), 1)
        self.assertIn("Not enough free disk", self.host.alerts[-1])
        self.assertNotIn("pull", self.host.calls)
        self.assertNotIn("stop", self.host.calls)
        self.host.present = set(images("1").values()) | set(images("2").values())
        self.assertEqual(self.run_deploy(self.release()), 0)

    def time_out_migration(self):
        original = self.host.compose

        def timed_out(env_file, *args, **kwargs):
            if "migrate" in args:
                raise CommandTimedOut("Migration timed out")
            return original(env_file, *args, **kwargs)

        self.host.compose = timed_out

    def test_a_timed_out_migration_blocks_even_though_nothing_has_changed_yet(self):
        self.time_out_migration()
        self.assertEqual(self.run_deploy(self.release()), 2)
        self.assertIn("remove benchq-migrate", self.host.calls)
        self.assertTrue(self.maintained())
        self.assertIsNone(self.host.running)

    def test_a_failed_migration_that_may_still_be_running_blocks(self):
        for cause in ("sessions", "container"):
            with self.subTest(cause):
                self.setUp()
                self.host.failures = {"migrate"}
                self.host.sessions = 1 if cause == "sessions" else 0
                self.host.container_removable = cause != "container"
                self.assertEqual(self.run_deploy(self.release()), 2)
                self.assertIn("may still be running", self.host.alerts[-1])
                self.assertTrue(self.maintained())
                self.assertIsNone(self.host.running)

    def test_a_partial_migration_blocks_with_maintenance_on_and_refuses_later_runs(self):
        original = self.host.compose

        def partial(env_file, *args, **kwargs):
            if "migrate" in args:
                self.host.revision_value = "0036a"
                raise CommandFailed("Migration failed (exit 1)")
            return original(env_file, *args, **kwargs)

        self.host.compose = partial
        self.assertEqual(self.run_deploy(self.release()), 2)
        self.assertTrue(self.maintained())
        self.assertIsNone(self.host.running)
        self.assertEqual(self.journal()["status"], "blocked")
        self.assertEqual(self.run_deploy(self.release(sequence=3)), 2)

    def test_failed_validation_after_a_migration_restores_the_old_images_on_the_new_schema(self):
        self.host.failures = {"start b validation"}
        self.assertEqual(self.run_deploy(self.release()), 1)
        self.assertEqual(self.host.running, (OLD, "serving"))
        state = self.state()
        self.assertEqual((state["commit"], state["revision"], state["image_head"]), (OLD, "0037", "0036"))
        record = json.loads((self.records / "schema-compatibility.json").read_text())
        self.assertEqual((record["image_commit"], record["database_revision"]), (OLD, "0037"))
        self.assertEqual(envfile.parse((self.root / "deployment.env").read_text())
                         ["BENCHQ_SCHEMA_COMPATIBILITY_FILE"], "/run/benchq/schema-compatibility.json")
        self.assertNotIn("already started writing", self.host.alerts[-1])

    def test_a_failure_after_activation_says_the_new_release_may_have_written(self):
        self.host.failures = {"start b serving"}
        self.assertEqual(self.run_deploy(self.release()), 1)
        self.assertIn("already started writing", self.host.alerts[-1])

    def test_a_failed_rollback_blocks(self):
        self.host.failures = {"start b validation", "start a serving"}
        self.assertEqual(self.run_deploy(self.release()), 2)
        self.assertTrue(self.maintained())

    def test_stale_changed_or_tampered_releases_are_held(self):
        self.assertEqual(self.run_deploy(self.release(sequence=1)), 1)
        changed = self.release(baseline={"commit": NEW, "images": images("1"), "revision": "0036",
                                         "image_head": "0036"})
        self.assertEqual(self.run_deploy(changed), 1)
        self.assertEqual(self.run_deploy(self.release(compose_digest="sha256:" + "0" * 64)), 1)
        value = self.release()
        self.assertEqual(self.deployer.run(lambda: self.deployer.deploy(
            value["release_id"], "sha256:" + "0" * 64, 2), label="deploy"), 1)
        self.assertNotIn("stop", self.host.calls)

    def test_a_release_that_was_rolled_back_cannot_be_replayed(self):
        self.host.failures = {"start b validation"}
        value = self.release()
        self.run_deploy(value)
        self.host.failures = set()
        self.assertEqual(self.run_deploy(value), 1)
        self.assertEqual(self.host.running, (OLD, "serving"))

    def test_disabled_holds(self):
        (self.root / "disabled").touch()
        self.assertEqual(self.run_deploy(self.release()), 1)
        self.assertNotIn("stop", self.host.calls)

    def test_refresh_config_returns_to_the_previous_version_when_the_new_one_fails(self):
        original = self.host.compose

        def refuse_version_two(env_file, *args, **kwargs):
            env = envfile.parse(Path(env_file).read_text())
            if args[0] == "up" and env["BACKEND_ENV_FILE"].endswith("backend-2.env"):
                raise CommandFailed("Start services failed (exit 1)")
            return original(env_file, *args, **kwargs)

        (self.root / "config").mkdir()
        (self.root / "config" / "backend-1.env").write_text("DATABASE_URL='old'\n")
        self.host.compose = refuse_version_two
        code = self.deployer.run(lambda: self.deployer.refresh_config(2), label="refresh-config")
        self.assertEqual(code, 1)
        self.assertEqual(self.state()["config_version"], 1)
        self.assertEqual(self.host.running, (OLD, "serving"))

    def test_check_reports_an_app_left_in_validation_mode(self):
        self.host.running = (OLD, "validation")
        with self.assertRaisesRegex(deploy.Held, "validation mode"):
            self.deployer.check()


class HostTests(unittest.TestCase):
    def host(self, answer=lambda args: ""):
        host, commands = Host({}), []

        def run(label, args, **kwargs):
            commands.append(args)
            return answer(args)

        host._run = run
        return host, commands

    def test_only_digest_references_of_the_asked_repository_are_listed(self):
        repository = manifests.IMAGE_PREFIX + "backend"
        wanted = f"{repository}@sha256:{'1' * 64}"
        listing = "\n".join([wanted, wanted, f"{repository}@<none>", f"{repository}-old@sha256:{'2' * 64}",
                             "postgres@sha256:" + "3" * 64])
        host, commands = self.host(lambda args: listing)
        self.assertEqual(host.local_images(repository), [wanted])
        self.assertEqual(commands[0][-1], repository)

    def test_an_image_is_removed_without_force(self):
        host, commands = self.host()
        host.remove_image("repository@sha256:x")
        self.assertEqual(commands, [["docker", "image", "rm", "repository@sha256:x"]])

    def test_an_image_that_cannot_be_inspected_counts_as_absent(self):
        def fail(args):
            raise CommandFailed("Inspect image failed (exit 1)")

        self.assertFalse(self.host(fail)[0].has_image("image"))
        self.assertTrue(self.host()[0].has_image("image"))

    def test_the_docker_data_directory_is_checked_for_space(self):
        host, _ = self.host(lambda args: "/data/docker")
        self.assertEqual(host.image_roots()[0], Path("/data/docker"))

    def test_a_scratch_database_whose_start_times_out_is_still_removed(self):
        host, commands = Host({"POSTGRES_USER": "u", "POSTGRES_DB": "d"}), []

        def run(label, args, **kwargs):
            commands.append(args[1])
            if args[1] == "run":
                raise CommandTimedOut("Start scratch database timed out")
            return ""

        host._run = run
        with self.assertRaises(CommandTimedOut):
            host.restore_check("image", Path("dump"), "scratch")
        self.assertEqual(commands, ["run", "rm"])

    def test_a_file_hash_matches_the_hash_of_its_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "dump"
            path.write_bytes(b"x" * (3 * 1024 * 1024 + 5))
            self.assertEqual(manifests.file_sha256(path), manifests.sha256(path.read_bytes()))

    def test_a_malformed_webhook_address_does_not_raise(self):
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertFalse(alert.send("https://[not-an-address", "message"))


class EnvFileTests(unittest.TestCase):
    def test_values_survive_quotes_dollars_hashes_and_newlines(self):
        values = {"A": "p$ss'word # not a comment", "B": "line one\nline two", "C": "", "D": '{"k": "v\\n"}'}
        self.assertEqual(envfile.parse(envfile.render(values)), values)

    def test_undeliverable_values_are_refused_without_being_printed(self):
        for value in ("ends\\", "secret\\'x", "nul\x00"):
            with self.subTest(), self.assertRaises(ValueError) as refused:
                envfile.render({"KEY": value})
            self.assertNotIn("secret", str(refused.exception))


class ManifestTests(unittest.TestCase):
    def test_missing_or_failed_release_evidence_is_refused(self):
        case = DeployerTests("test_disabled_holds")
        case.setUp()
        self.addCleanup(case.doCleanups)
        good = case.release()
        manifests.validate(good)
        broken = {
            "no workflow": {"workflow": None},
            "another repository": {"workflow": dict(good["workflow"], repository="someone/else")},
            "another branch": {"workflow": dict(good["workflow"], ref="refs/heads/x")},
            "failed CI": {"results": {"ci": "failure", "images": "success"}},
            "no results": {"results": None},
            "no platform": {"platform": None},
            "no checks": {"checks": []},
            "no migration checks": {"checks": list(manifests.CHECKS)},
            "foreign image": {"images": dict(good["images"], backend="ghcr.io/else/benchq-backend@sha256:" + "2" * 64)},
        }
        for name, change in broken.items():
            with self.subTest(name), self.assertRaises(manifests.ManifestError):
                manifests.validate(dict(good, **change))

    def test_pending_migrations_must_match_the_revision_change(self):
        case = DeployerTests("test_disabled_holds")
        case.setUp()
        self.addCleanup(case.doCleanups)
        value = case.release()
        value["schema"]["pending"] = []
        with self.assertRaises(manifests.ManifestError):
            manifests.validate(value)


if __name__ == "__main__":
    unittest.main()
