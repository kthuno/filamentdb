"""Synthetic, atomic, user-approved printer color synchronization."""

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from src import database
from src.http_server import Handler
from src.locations import sync_ams_slots
from src.printer_service import PrinterService
from src.printer_sync import SyncConflict, apply_colors, apply_placements, compare


class PrinterSyncTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        patcher = patch.object(database, "DB", Path(temp.name) / "test.sqlite3")
        patcher.start()
        self.addCleanup(patcher.stop)
        database.initialize()
        with database.connect() as conn:
            self.place = conn.execute(
                "INSERT INTO locations (name,kind) VALUES ('Synthetic AMS','ams_2_pro')"
            ).lastrowid
            self.spool = conn.execute(
                "INSERT INTO filaments (name,manufacturer,material,material_subtype,color_hex,color,weight,remaining,label_token,location_id,location_slot) VALUES ('Synthetic spool','Test','PLA','Basic','#000000','Black',1000,800,'synthetic-permanent-token',?,1)",
                (self.place,),
            ).lastrowid
        self.snapshot = {
            "connection": {"status": "connected", "stale": False},
            "ams_units": [
                {
                    "id": "0",
                    "slots": [
                        {
                            "id": "0",
                            "occupied": True,
                            "material": "PLA",
                            "color": "#FFFFFF",
                        }
                    ],
                }
            ],
        }
        self.mapping = [{"unit_id": "0", "location_id": self.place}]

    def row(self):
        with database.connect() as conn:
            return dict(
                conn.execute(
                    "SELECT * FROM filaments WHERE id=?", (self.spool,)
                ).fetchone()
            )

    def preview(self):
        with database.connect() as conn:
            return compare(conn, self.snapshot, self.mapping)["rows"]

    def apply(self, rows):
        with database.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            apply_colors(conn, self.snapshot, {"rows": rows})

    def test_catalog_colors_cannot_be_overwritten_by_ams(self):
        before_link = self.preview()[0]
        self.assertTrue(before_link["selectable"])
        with database.connect() as conn:
            conn.execute(
                "UPDATE filaments SET catalog_id=? WHERE id=?", ("A00-A0", self.spool)
            )
        linked = self.preview()[0]
        self.assertTrue(linked["catalog_linked"])
        self.assertFalse(linked["selectable"])
        with self.assertRaises(SyncConflict):
            self.apply([before_link])
        self.assertEqual(self.row()["color_hex"], "#000000")

    def test_placements_swap_preserves_roll_identity_and_rejects_stale_preview(self):
        self.snapshot["ams_units"][0]["slots"].append(
            {"id": "1", "occupied": True, "material": "PLA", "color": "#000000"}
        )
        with database.connect() as conn:
            second = conn.execute(
                """INSERT INTO filaments
                (name,manufacturer,material,color_hex,weight,remaining,label_token,location_id,location_slot)
                VALUES ('Other spool','Test','PLA','#FFFFFF',1000,123,'second-token',?,2)""",
                (self.place,),
            ).lastrowid
        first, second_slot, *_ = self.preview()
        changes = [
            {"row": first, "filament_id": second, "source": [self.place, 2]},
            {"row": second_slot, "filament_id": self.spool, "source": [self.place, 1]},
        ]
        payload = {"changes": changes}
        before = self.row()
        with database.connect() as conn:
            with self.assertRaises(SyncConflict):
                apply_placements(conn, self.snapshot, {"changes": changes[:1]})
            self.assertEqual(self.row(), before)
            apply_placements(conn, self.snapshot, payload)
            sync_ams_slots(conn)
        after = self.row()
        self.assertEqual(after.pop("location_slot"), 2)
        self.assertEqual(after.pop("active_slot"), "Synthetic AMS · slot 2")
        self.assertEqual(after.pop("location"), "Synthetic AMS · slot 2")
        for key in ("location_slot", "active_slot", "location"):
            before.pop(key)
        self.assertEqual(after, before)
        with database.connect() as conn, self.assertRaises(SyncConflict):
            apply_placements(conn, self.snapshot, payload)

    def test_placements_clear_only_reported_empty_slots_with_current_telemetry(self):
        slot = self.snapshot["ams_units"][0]["slots"][0]
        slot["occupied"] = False
        row = self.preview()[0]
        payload = {"changes": [{"row": row, "filament_id": None, "source": None}]}
        with database.connect() as conn:
            slot["occupied"] = None
            with self.assertRaises(SyncConflict):
                apply_placements(conn, self.snapshot, payload)
            unknown = self.preview()[0]
            with self.assertRaises(SyncConflict):
                apply_placements(
                    conn,
                    self.snapshot,
                    {
                        "changes": [
                            {"row": unknown, "filament_id": None, "source": None}
                        ]
                    },
                )
            slot["occupied"] = False
            apply_placements(conn, self.snapshot, payload)
        self.assertIsNone(self.row()["location_id"])
        self.assertEqual(self.row()["remaining"], 800)

    def test_only_approved_color_changes_and_all_identity_fields_preserved(self):
        before = self.row()
        rows = self.preview()
        self.assertEqual(len(rows), 4)
        self.assertEqual(self.row(), before)
        self.assertTrue(rows[0]["selectable"])
        self.assertEqual(rows[0]["inventory_material"], "PLA")
        self.apply([rows[0]])
        after = self.row()
        self.assertEqual(after.pop("color_hex"), "#FFFFFF")
        before.pop("color_hex")
        self.assertEqual(after, before)

    def test_empty_unknown_missing_and_unchanged_are_not_selectable(self):
        for occupied, color in [
            (False, "#FFFFFF"),
            (None, "#FFFFFF"),
            (True, None),
            (True, "#000000"),
        ]:
            with self.subTest(occupied=occupied, color=color):
                slot = self.snapshot["ams_units"][0]["slots"][0]
                slot.update(occupied=occupied, color=color)
                self.assertFalse(self.preview()[0]["selectable"])
        with database.connect() as conn:
            conn.execute("DELETE FROM filaments WHERE id=?", (self.spool,))
        self.assertFalse(self.preview()[0]["selectable"])

    def test_stale_disconnected_expired_and_restart_tokens_rejected(self):
        row = self.preview()[0]
        for status, stale in [("disconnected", True), ("connected", True)]:
            self.snapshot["connection"].update(status=status, stale=stale)
            with self.assertRaises(SyncConflict):
                self.apply([row])
        self.snapshot["connection"].update(status="connected", stale=False)
        with (
            patch("src.printer_sync.time.time", return_value=row["issued_at"] + 121),
            self.assertRaises(SyncConflict),
        ):
            self.apply([row])
        with (
            patch("src.printer_sync.KEY", b"different-process-key"),
            self.assertRaises(SyncConflict),
        ):
            self.apply([row])
        self.assertEqual(self.row()["color_hex"], "#000000")

    def test_tampering_source_change_and_inventory_edit_rejected(self):
        original = self.preview()[0]
        for key, value in [
            ("reported_color", "#FF0000"),
            ("location_slot", 2),
            ("filament_id", 999),
            ("selectable", False),
        ]:
            row = {**original, key: value}
            with self.assertRaises(SyncConflict):
                self.apply([row])
        self.snapshot["ams_units"][0]["slots"][0]["color"] = "#FFFF00"
        with self.assertRaises(SyncConflict):
            self.apply([original])
        self.snapshot["ams_units"][0]["slots"][0]["color"] = "#FFFFFF"
        with database.connect() as conn:
            conn.execute(
                "UPDATE filaments SET color_hex='#123456' WHERE id=?", (self.spool,)
            )
        with self.assertRaises(SyncConflict):
            self.apply([original])

    def test_occupant_location_type_and_archived_changes_rejected(self):
        for sql in (
            "UPDATE filaments SET location_slot=2",
            "UPDATE filaments SET archived=1",
            "UPDATE locations SET kind='ams_ht'",
        ):
            with self.subTest(sql=sql):
                row = self.preview()[0]
                with database.connect() as conn:
                    conn.execute(sql)
                with self.assertRaises(SyncConflict):
                    self.apply([row])
                with database.connect() as conn:
                    conn.execute("UPDATE filaments SET location_slot=1,archived=0")
                    conn.execute("UPDATE locations SET kind='ams_2_pro'")

    def test_invalid_second_row_cannot_partially_commit_first(self):
        row = self.preview()[0]
        with self.assertRaises(SyncConflict):
            self.apply([row, {**row, "token": "invalid"}])
        self.assertEqual(self.row()["color_hex"], "#000000")
        with self.assertRaises(SyncConflict):
            self.apply([row, row])

    def test_committed_profile_revision_rejects_old_worker_during_handover(self):
        with database.connect() as conn:
            conn.execute(
                "INSERT INTO printer_profiles (id,revision,name,model,host,serial,access_code,ca_pem,port,enabled) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    "profile-a",
                    "revision-1",
                    "Synthetic",
                    "x2d",
                    "127.0.0.1",
                    "SYNTHETIC",
                    "synthetic",
                    "",
                    8883,
                    1,
                ),
            )
        self.snapshot["profile_context"] = ["profile-a", "revision-1"]
        row = self.preview()[0]
        with database.connect() as conn:
            conn.execute("UPDATE printer_profiles SET revision='revision-2'")
        with self.assertRaises(SyncConflict):
            self.apply([row])
        with database.connect() as conn:
            conn.execute("UPDATE printer_profiles SET revision='revision-1'")
        self.apply([row])
        self.assertEqual(self.row()["color_hex"], "#FFFFFF")

    def test_profile_switch_or_edit_invalidates_approval(self):
        self.snapshot["profile_context"] = ["profile-a", "revision-1"]
        row = self.preview()[0]
        for context in (["profile-b", "revision-2"], ["profile-a", "revision-3"]):
            self.snapshot["profile_context"] = context
            with self.assertRaises(SyncConflict):
                self.apply([row])
        self.assertEqual(self.row()["color_hex"], "#000000")

    def test_mapping_validation(self):
        for mapping in (
            [],
            self.mapping * 2,
            [{"unit_id": "0", "location_id": True}],
            [{"unit_id": "bad", "location_id": self.place}],
        ):
            with database.connect() as conn, self.assertRaises(ValueError):
                compare(conn, self.snapshot, mapping)
        self.snapshot["ams_units"][0]["slots"][0]["id"] = "4"
        with database.connect() as conn, self.assertRaises(ValueError):
            compare(conn, self.snapshot, self.mapping)

    def test_http_origin_preview_commit_and_localized_conflict(self):
        service = PrinterService({})
        service._enabled = True
        service._set("connected")
        service._receive(
            json.dumps(
                {
                    "print": {
                        "ams": {
                            "ams": [
                                {
                                    "id": "0",
                                    "tray": [
                                        {
                                            "id": "0",
                                            "tray_type": "PLA",
                                            "tray_color": "FFFFFFFF",
                                        }
                                    ],
                                }
                            ]
                        }
                    }
                }
            ).encode()
        )
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        server.printer_service = service
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        base = f"http://127.0.0.1:{server.server_port}"

        def post(path, data, origin=None):
            headers = {"Content-Type": "application/json", "Accept-Language": "en"}
            if origin:
                headers["Origin"] = origin
            return opener.open(
                urllib.request.Request(
                    base + path, data=json.dumps(data).encode(), headers=headers
                ),
                timeout=3,
            )

        try:
            with self.assertRaises(urllib.error.HTTPError) as error:
                post("/api/printers/colors", {}, "https://example.com")
            self.assertEqual(error.exception.code, 403)
            error.exception.close()
            with post("/api/printers/compare", self.mapping) as response:
                rows = json.load(response)["rows"]
            self.assertEqual(self.row()["color_hex"], "#000000")
            with post("/api/printers/colors", {"rows": [rows[0]]}) as response:
                self.assertTrue(json.load(response)["ok"])
            with self.assertRaises(urllib.error.HTTPError) as error:
                post("/api/printers/colors", {"rows": [rows[0]]})
            self.assertEqual(error.exception.code, 409)
            with error.exception as response:
                self.assertEqual(
                    json.load(response)["error_key"], "api.printer_sync_conflict"
                )
            with database.connect() as conn:
                replacement = conn.execute(
                    """INSERT INTO filaments
                    (name,manufacturer,material,color_hex,weight,remaining,label_token)
                    VALUES ('Replacement','Test','PLA','#FFFFFF',1000,123,'replacement-token')"""
                ).lastrowid
            with post("/api/printers/compare", self.mapping) as response:
                row = json.load(response)["rows"][0]
            placement = {
                "changes": [
                    {"row": row, "filament_id": replacement, "source": [None, None]}
                ]
            }
            with post("/api/printers/placements", placement) as response:
                self.assertTrue(json.load(response)["ok"])
            self.assertIsNone(self.row()["location_id"])
            with database.connect() as conn:
                spool = conn.execute(
                    "SELECT location_id, location_slot, active_slot FROM filaments WHERE id=?",
                    (replacement,),
                ).fetchone()
            self.assertEqual(tuple(spool), (self.place, 1, "Synthetic AMS · slot 1"))
        finally:
            server.shutdown()
            server.server_close()
            thread.join()
