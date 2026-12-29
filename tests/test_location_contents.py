"""Slot assignment preserves roll identity and consumption in one transaction."""

import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from src import database
from src.locations import assign_location_content, sync_ams_slots


class LocationContentsTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        patcher = patch.object(
            database, "DB", Path(self.directory.name) / "test.sqlite3"
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        database.initialize()
        with database.connect() as conn:
            self.ams = conn.execute(
                "INSERT INTO locations (name,kind) VALUES ('Test AMS','ams_2_pro')"
            ).lastrowid
            self.box = conn.execute(
                "INSERT INTO locations (name,kind) VALUES ('Test box','box')"
            ).lastrowid
            self.first = conn.execute(
                "INSERT INTO filaments (name,manufacturer,material,weight,remaining,label_token) VALUES ('First','Test','PLA',1000,800,'first-token')"
            ).lastrowid
            self.second = conn.execute(
                "INSERT INTO filaments (name,manufacturer,material,weight,remaining,label_token) VALUES ('Second','Test','PETG',1000,600,'second-token')"
            ).lastrowid
            conn.execute(
                "INSERT INTO consumption (filament_id,grams,note) VALUES (?,200,'Preserve')",
                (self.first,),
            )

    def assign(self, place, slot, spool, expected=None):
        with database.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            assign_location_content(
                conn,
                place,
                {"slot": slot, "filament_id": spool, "expected_filament_id": expected},
            )
            sync_ams_slots(conn)

    def spool(self, identity):
        with database.connect() as conn:
            return dict(
                conn.execute(
                    "SELECT * FROM filaments WHERE id=?", (identity,)
                ).fetchone()
            )

    def test_replace_move_and_clear_leave_weights_tokens_and_history_unchanged(self):
        self.assign(self.ams, 1, self.first)
        self.assertEqual(self.spool(self.first)["active_slot"], "Test AMS · slot 1")
        self.assign(self.box, 1, self.second)
        self.assign(self.ams, 1, self.second, self.first)
        first, second = self.spool(self.first), self.spool(self.second)
        self.assertIsNone(first["location_id"])
        self.assertEqual(first["location"], "")
        self.assertEqual(first["active_slot"], "")
        self.assertEqual(second["location_id"], self.ams)
        self.assertEqual(second["active_slot"], "Test AMS · slot 1")
        self.assertEqual(first["remaining"], 800)
        self.assertEqual(second["remaining"], 600)
        self.assertEqual(first["label_token"], "first-token")
        self.assertEqual(second["label_token"], "second-token")
        with database.connect() as conn:
            self.assertEqual(
                conn.execute(
                    "SELECT COUNT(*) FROM consumption WHERE filament_id=?",
                    (self.first,),
                ).fetchone()[0],
                1,
            )
        self.assign(self.ams, 1, None, self.second)
        self.assertIsNone(self.spool(self.second)["location_id"])
        self.assertEqual(self.spool(self.second)["active_slot"], "")

    def test_stale_choice_and_invalid_selection_preserve_both_occupants(self):
        self.assign(self.ams, 2, self.first)
        self.assign(self.box, 1, self.second)
        before = [self.spool(self.first), self.spool(self.second)]
        for place, slot, spool, expected in (
            (self.ams, 2, self.second, None),
            (self.box, 2, self.first, self.second),
            (self.ams, 2, 999999, self.first),
            (self.ams, 2, True, self.first),
            (self.ams, True, self.second, self.first),
            (999999, 1, self.second, None),
        ):
            with self.subTest(place=place, slot=slot, spool=spool):
                with self.assertRaises(ValueError):
                    self.assign(place, slot, spool, expected)
                self.assertEqual(
                    [self.spool(self.first), self.spool(self.second)], before
                )

    def test_archived_roll_is_rejected_and_empty_roll_does_not_become_active(self):
        with database.connect() as conn:
            conn.execute(
                "UPDATE filaments SET remaining=0,archived=1 WHERE id=?", (self.second,)
            )
        with self.assertRaises(ValueError):
            self.assign(self.ams, 1, self.second)
        with database.connect() as conn:
            conn.execute("UPDATE filaments SET archived=0 WHERE id=?", (self.second,))
        self.assign(self.ams, 4, self.second)
        self.assertEqual(self.spool(self.second)["location_slot"], 4)
        self.assertEqual(self.spool(self.second)["active_slot"], "")

    def test_active_label_conflict_rolls_back_displacement_and_movement(self):
        with database.connect() as conn:
            conn.execute("UPDATE filaments SET remaining=0 WHERE id=?", (self.first,))
        self.assign(self.ams, 1, self.first)
        with database.connect() as conn:
            conn.execute(
                "INSERT INTO filaments (name,manufacturer,material,weight,remaining,label_token,active_slot) VALUES ('Third','Test','PLA',1000,1000,'third-token','Test AMS · slot 1')"
            )
        before = [self.spool(self.first), self.spool(self.second)]
        with self.assertRaises(sqlite3.IntegrityError):
            self.assign(self.ams, 1, self.second, self.first)
        self.assertEqual([self.spool(self.first), self.spool(self.second)], before)

    def test_shelf_accepts_multiple_spools_and_preserves_legacy_locations(self):
        from src.filaments import save_filament
        from src.locations import save_location

        with database.connect() as conn:
            conn.execute("ALTER TABLE locations RENAME TO current_locations")
            conn.execute("""CREATE TABLE locations (
                id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                kind TEXT NOT NULL CHECK(kind IN ('box', 'ams_ht', 'ams_2_pro')))""")
            conn.execute(
                "INSERT INTO locations (id,name,kind) SELECT id,name,kind FROM current_locations"
            )
            conn.execute("DROP TABLE current_locations")
        database.initialize()
        database.initialize()
        with database.connect() as conn:
            self.assertEqual(
                conn.execute(
                    "SELECT kind FROM locations WHERE id=?", (self.ams,)
                ).fetchone()["kind"],
                "ams_2_pro",
            )
            save_location(conn, {"name": "Shelf", "kind": "shelf"})
            shelf = conn.execute(
                "SELECT id FROM locations WHERE name='Shelf'"
            ).fetchone()["id"]
            save_filament(
                conn,
                {
                    "name": "Synthetic spool",
                    "manufacturer": "Test",
                    "material": "PLA",
                    "weight": 1000,
                    "remaining": 500,
                    "price": 0,
                    "diameter": 1.75,
                    "nozzle_temp": 0,
                    "bed_temp": 0,
                    "color_hex": "#123456",
                    "location_id": shelf,
                    "quantity": 2,
                },
            )
            rows = conn.execute(
                "SELECT * FROM filaments WHERE location_id=?", (shelf,)
            ).fetchall()
            self.assertEqual(len(rows), 2)
            self.assertEqual({row["location_slot"] for row in rows}, {None})
            self.assertEqual(len({row["label_token"] for row in rows}), 2)
            with self.assertRaises(ValueError):
                save_location(conn, {"name": "Shelf", "kind": "box"}, shelf)

    def test_configured_shelves_keep_assignments_when_capacity_changes(self):
        from src.locations import save_location

        rack = {
            "name": "Rack",
            "kind": "shelf",
            "shelf_count": 2,
            "spools_per_shelf": 2,
        }
        with database.connect() as conn:
            save_location(conn, rack)
            identity = conn.execute(
                "SELECT id FROM locations WHERE name='Rack'"
            ).fetchone()["id"]
            conn.execute(
                "UPDATE filaments SET location_id=?,location='Rack' WHERE id=?",
                (identity, self.first),
            )
        database.initialize()
        self.assertIsNone(self.spool(self.first)["location_slot"])
        self.assign(identity, 2, self.first)
        self.assign(identity, 101, self.second)
        for invalid in (3, 201):
            with self.assertRaises(ValueError):
                self.assign(identity, invalid, self.first)
        with database.connect() as conn:
            for smaller in (dict(rack, shelf_count=1), dict(rack, spools_per_shelf=1)):
                with self.assertRaises(ValueError):
                    save_location(conn, smaller, identity)
            save_location(
                conn, dict(rack, name="Storage", spools_per_shelf=3), identity
            )
        self.assertEqual(self.spool(self.first)["location_slot"], 2)
        self.assertEqual(self.spool(self.second)["location_slot"], 101)
        self.assertEqual(self.spool(self.second)["location"], "Storage · hylde 2")
        self.assertEqual(self.spool(self.second)["active_slot"], "")
