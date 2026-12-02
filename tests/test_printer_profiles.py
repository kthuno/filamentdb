"""Disposable profile persistence and synthetic connection selection tests."""

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from src import database
from src.http_server import Handler
from src.printer_manager import PrinterManager
from src.printer_profiles import (
    ProfileConflict,
    active_settings,
    import_legacy,
    profiles,
    save,
)
from tests.test_printer import Certificates


class FakeService:
    def __init__(self, environ=None, settings=None):
        self.settings = settings
        self.started = False
        self.stopped = False

    def start(self):
        self.started = True

    def stop(self):
        self.stopped = True

    def api_snapshot(self):
        return {
            "enabled": bool(self.settings),
            "printers": [{}] if self.settings else [],
        }

    @contextmanager
    def locked_snapshot(self):
        yield {"ams_units": []}


class PrinterProfileTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        patcher = patch.object(database, "DB", self.directory / "profiles.sqlite3")
        patcher.start()
        self.addCleanup(patcher.stop)
        database.initialize()
        self.pem = Certificates(self.directory).ca_file.read_text()
        self.payload = {
            "name": "Synthetic printer",
            "model": "x2d",
            "host": "127.0.0.1",
            "serial": "SYNTHETIC0001",
            "access_code": "synthetic-code",
            "ca_pem": self.pem,
            "enabled": True,
        }

    def create(self, **changes):
        with database.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            save(conn, None, self.payload | changes, "POST")
            return profiles(conn)[-1]

    def update(self, record, **changes):
        with database.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            save(conn, record["id"], record | changes, "PUT")

    def test_roundtrip_redaction_repeatable_migration_and_secret_retention(self):
        record = self.create()
        self.assertNotIn("synthetic-code", json.dumps(record))
        self.assertNotIn("ca_pem", record)
        self.assertTrue(record["has_access_code"])
        database.initialize()
        self.update(record, name="Edited", access_code="", ca_pem="")
        with database.connect() as conn:
            current, settings = active_settings(conn)
            self.assertEqual(current["name"], "Edited")
            self.assertEqual(settings.access_code, "synthetic-code")
            self.assertEqual(settings.ca_pem, self.pem)
            self.assertNotIn("synthetic-code", repr(settings))
        with self.assertRaises(ProfileConflict):
            self.update(record, name="Stale")

    def test_activation_is_exclusive_and_invalid_activation_rolls_back(self):
        first = self.create(name="A")
        second = self.create(
            name="B", enabled=False, host="", serial="", access_code="", ca_pem=""
        )
        with self.assertRaises(ValueError):
            self.update(second, enabled=True)
        with database.connect() as conn:
            self.assertEqual(active_settings(conn)[0]["id"], first["id"])
        self.update(second, **(self.payload | {"name": "B"}))
        with database.connect() as conn:
            rows = profiles(conn)
            self.assertEqual(sum(row["enabled"] for row in rows), 1)
            self.assertEqual(active_settings(conn)[0]["id"], second["id"])
        with self.assertRaises(ProfileConflict):
            self.update(first, enabled=True)

    def test_validation_never_echoes_credentials(self):
        for change in (
            {"host": "https://invalid/"},
            {"serial": "bad/serial"},
            {"model": "unknown"},
            {"port": True},
            {"enabled": "true"},
            {"access_code": "secret\n"},
            {"ca_pem": "invalid"},
            {"ca_pem": self.pem + "\n-----BEGIN PRIVATE KEY-----"},
            {"name": []},
            {"ca_pem": "é"},
        ):
            with (
                self.subTest(change=list(change)),
                self.assertRaises(ValueError) as error,
            ):
                self.create(**change)
            self.assertNotIn("synthetic-code", str(error.exception))
        with database.connect() as conn:
            self.assertEqual(profiles(conn), [])

    def test_legacy_import_once_and_deletion_does_not_resurrect(self):
        env = {
            "BAMBU_ENABLED": "true",
            "BAMBU_HOST": "127.0.0.1",
            "BAMBU_SERIAL": "SYNTHETIC0001",
            "BAMBU_ACCESS_CODE": "synthetic-code",
            "BAMBU_CA_FILE": str(self.directory / "ca.pem"),
        }
        with database.connect() as conn:
            import_legacy(conn, env)
            record = profiles(conn)[0]
            self.assertEqual(record["model"], "bambu")
            save(conn, record["id"], {"revision": record["revision"]}, "DELETE")
            import_legacy(conn, env)
            self.assertEqual(profiles(conn), [])

    def test_invalid_legacy_import_can_be_replaced_by_ui_profile(self):
        with database.connect() as conn:
            import_legacy(conn, {"BAMBU_ENABLED": "true"})
            self.assertEqual(profiles(conn), [])
        self.create()
        with database.connect() as conn:
            import_legacy(conn, {"BAMBU_ENABLED": "true"})
            self.assertEqual(len(profiles(conn)), 1)

    def test_manager_replaces_cache_and_does_not_restart_for_inactive_changes(self):
        first = self.create(name="A")
        manager = PrinterManager(FakeService)
        manager.reconfigure()
        old = manager._service
        second = self.create(name="B", enabled=False)
        manager.reconfigure()
        self.assertIs(manager._service, old)
        with manager.locked_snapshot() as snapshot:
            context = snapshot["profile_context"]
        self.update(second, enabled=True)
        manager.reconfigure()
        self.assertTrue(old.stopped)
        self.assertTrue(manager._service.started)
        with manager.locked_snapshot() as snapshot:
            self.assertNotEqual(snapshot["profile_context"], context)
        state = manager.api_snapshot()
        self.assertEqual(state["printers"][0]["profile_id"], second["id"])
        self.assertEqual(state["printers"][0]["configured_model"], "Bambu Lab X2D")
        self.assertNotIn(first["id"], json.dumps(state))
        with database.connect() as conn:
            active = next(row for row in profiles(conn) if row["enabled"])
        self.update(active, enabled=False)
        manager.reconfigure()
        self.assertFalse(manager.api_snapshot()["enabled"])

    def test_http_crud_origin_conflict_and_after_commit_reconfigure(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        manager = PrinterManager(FakeService)
        server.printer_service = manager
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        base = f"http://127.0.0.1:{server.server_port}"

        def request(path, method="GET", data=None, origin=None):
            headers = {"Content-Type": "application/json", "Accept-Language": "en"}
            if origin:
                headers["Origin"] = origin
            return opener.open(
                urllib.request.Request(
                    base + path,
                    method=method,
                    data=json.dumps(data).encode() if data is not None else None,
                    headers=headers,
                )
            )

        with self.assertRaises(urllib.error.HTTPError) as error:
            request("/api/printers", "POST", self.payload, "https://other.invalid")
        self.assertEqual(error.exception.code, 403)
        with request("/api/printers", "POST", self.payload) as response:
            self.assertEqual(response.status, 201)
        self.assertTrue(manager._service.started)
        with request("/api/printers") as response:
            raw = response.read().decode()
            self.assertNotIn("synthetic-code", raw)
            record = json.loads(raw)["profiles"][0]
        with request(
            "/api/printers/" + record["id"], "PUT", record | {"enabled": False}
        ):
            pass
        self.assertFalse(manager.api_snapshot()["enabled"])
        with self.assertRaises(urllib.error.HTTPError) as error:
            request(
                "/api/printers/" + record["id"],
                "DELETE",
                {"revision": record["revision"]},
            )
        self.assertEqual(error.exception.code, 409)
        self.assertEqual(
            json.loads(error.exception.read())["error_key"],
            "api.printer_profile_conflict",
        )
