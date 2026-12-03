"""Exercise the real production Compose model with synthetic runtime configuration, never a database."""
import copy
import importlib.util
import os
import secrets
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / "validate_compose.py"
spec = importlib.util.spec_from_file_location("validate_compose", SOURCE)
compose = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compose)


class ComposeContract(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix="benchq-compose-")
        self.addCleanup(self.folder.cleanup)
        root = Path(self.folder.name)
        runtime = root / "backend.env"
        # Generated synthetic credentials, never connected to a database or committed as literals.
        fixture_password = secrets.token_hex(16)
        runtime.write_text(f"DATABASE_URL=postgresql://check:{fixture_password}@db:5432/check\n")
        backend = "sha256:" + "b" * 64
        self.settings = {"BENCHQ_PROJECT_NAME": "benchq-contract-check", "BENCHQ_PLATFORM": "linux/amd64",
                         "FRONTEND_IMAGE": "ghcr.io/example/frontend@sha256:" + "a" * 64,
                         "BACKEND_IMAGE": "ghcr.io/example/backend@" + backend, "BACKEND_DIGEST": backend,
                         "POSTGRES_IMAGE": "postgres:16-alpine@sha256:" + "c" * 64,
                         "BACKEND_ENV_FILE": str(runtime), "POSTGRES_USER": "check", "POSTGRES_DB": "check",
                         "POSTGRES_PASSWORD": fixture_password, "DB_VOLUME": "existing-check-db",
                         "CODEX_AUTH_VOLUME": "existing-check-codex", "ANTIGRAVITY_AUTH_VOLUME": "existing-check-agy",
                         "LINKEDIN_AUTH_DIR": str(root), "BACKUP_DIR": str(root), "DEPLOYMENT_STATE_DIR": str(root)}
        self.env_file = root / "deployment.env"
        self.env_file.write_text("\n".join(f"{k}={v}" for k, v in self.settings.items()))
        # Do not inherit a real shell's production settings into fixture resolution.
        with patch.dict(os.environ, {"PATH": os.environ["PATH"], "HOME": os.environ["HOME"]}, clear=True):
            self.model = compose.resolve(str(self.env_file))

    def test_real_config_passes_and_defaults_to_validation(self):
        self.assertEqual(compose.validate(self.model), [])
        for service in ("backend", "worker"):
            self.assertEqual(self.model["services"][service]["environment"]["BENCHQ_VALIDATION_MODE"], "true")
        self.assertNotIn("DATABASE_URL", self.model["services"]["frontend"]["environment"])

    def test_rejects_mutable_image_public_backend_and_wrong_database(self):
        model = copy.deepcopy(self.model)
        model["services"]["frontend"]["image"] = "frontend:latest"
        model["services"]["backend"]["ports"] = [{"target": 8000, "published": "8000"}]
        model["services"]["worker"]["environment"]["DATABASE_URL"] = "postgresql://localhost/other"
        errors = compose.validate(model)
        self.assertIn("frontend: immutable image digest required", errors)
        self.assertIn("backend: public ports refused", errors)
        self.assertIn("worker: database connection does not match the configured database", errors)

    def test_backend_configuration_cannot_leak_to_frontend(self):
        self.model["services"]["frontend"]["environment"]["DATABASE_URL"] = "planted-value"
        self.assertIn("frontend: unexpected runtime environment setting", compose.validate(self.model))

    def test_readiness_and_known_proxy_port_cannot_be_dropped(self):
        self.model["services"]["worker"]["healthcheck"] = {}
        self.model["services"]["frontend"]["ports"][0]["published"] = "4000"
        errors = compose.validate(self.model)
        self.assertIn("worker: readiness/health check required", errors)
        self.assertIn("frontend: exactly one loopback frontend port required", errors)

    def test_rejects_new_storage_and_writable_or_created_state_mount(self):
        model = copy.deepcopy(self.model)
        model["volumes"]["pgdata"]["external"] = False
        state = next(m for m in model["services"]["backend"]["volumes"] if m["target"] == "/run/benchq")
        state["read_only"] = False
        state["bind"]["create_host_path"] = True
        errors = compose.validate(model)
        self.assertIn("pgdata: explicit existing volume required", errors)
        self.assertIn("backend: deployment records must be mounted read-only", errors)
        self.assertIn("backend: bind must use an existing absolute source", errors)

    def test_rejects_mismatched_digest_and_startup_migration(self):
        self.model["services"]["worker"]["environment"]["BENCHQ_IMAGE_DIGEST"] = "sha256:" + "d" * 64
        self.model["services"]["backend"]["environment"]["BENCHQ_MIGRATION_OWNER"] = "startup"
        errors = compose.validate(self.model)
        self.assertIn("worker: image identity must match backend digest", errors)
        self.assertIn("backend: production/deployer settings required", errors)

    def test_database_image_must_be_tagged_postgres_16(self):
        digest = "@sha256:" + "c" * 64
        for image in ("postgres:17-alpine", "postgres:160", "postgres", "example/other:16"):
            self.model["services"]["db"]["image"] = image + digest
            self.assertIn("db: a postgres:16 tag is required beside the digest", compose.validate(self.model), image)
        for image in ("postgres:16", "postgres:16.4-alpine3.20", "docker.io/library/postgres:16-alpine"):
            self.model["services"]["db"]["image"] = image + digest
            self.assertEqual(compose.validate(self.model), [], image)


if __name__ == "__main__":
    unittest.main()
