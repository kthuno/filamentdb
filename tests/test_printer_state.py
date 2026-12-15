"""Synthetic telemetry, API and transport-boundary regression tests."""

import json
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import patch

from src.http_server import Handler
from src.printer_service import PrinterService
from src.printer_state import MAX_PAYLOAD, PrinterState, color, number


class PrinterStateTest(unittest.TestCase):
    def setUp(self):
        self.now = 10.0
        self.state = PrinterState(lambda: self.now, lambda: 1700000000 + self.now)

    def send(self, report):
        return self.state.ingest(json.dumps({"print": report}).encode())

    def snapshot(self):
        return self.state.snapshot("connected")

    def test_normalization_zero_null_missing_and_partial(self):
        self.send(
            {
                "gcode_state": "RUNNING",
                "mc_percent": 0,
                "mc_remaining_time": "0",
                "layer_num": 0,
                "total_layer_num": 30,
                "subtask_name": "Synthetic job",
                "nozzle_temper": "250.5",
                "bed_target_temper": 0,
                "device": {"ctc": {"info": {"temp": 45}}},
            }
        )
        state = self.snapshot()
        self.assertEqual(state["printer"]["state"], "printing")
        self.assertEqual(state["job"]["progress_percent"], 0)
        self.assertEqual(state["job"]["remaining_minutes"], 0)
        self.assertEqual(state["temperatures"]["nozzle"]["current"], 250.5)
        self.assertEqual(state["temperatures"]["chamber"]["current"], 45)
        self.send({"bed_temper": 70, "nozzle_target_temper": None})
        self.assertEqual(self.snapshot()["job"], state["job"])
        self.assertIsNone(self.snapshot()["temperatures"]["nozzle"]["target"])

    def test_live_job_details_follow_reports_and_expire_independently(self):
        self.send(
            {
                "gcode_state": "RUNNING",
                "mc_remaining_time": "12",
                "stg_cur": 4,
                "spd_lvl": 3,
                "nozzle_diameter": "0.4",
                "nozzle_type": "hardened_steel",
                "cooling_fan_speed": "0",
                "big_fan1_speed": "9",
                "ams": {
                    "tray_now": "128",
                    "ams": [{"id": "128", "tray": [{"id": "0", "tray_type": "PETG"}]}],
                },
            }
        )
        report = self.snapshot()
        self.assertEqual(report["job"]["phase"], "changing_filament")
        self.assertEqual(
            report["job"]["estimated_finish_at"], "2023-11-14T22:25:30+00:00"
        )
        self.assertEqual(
            report["job"]["active_filament"], {"unit_id": "128", "slot_id": "0"}
        )
        self.assertEqual(report["printer"]["speed_mode"], "sport")
        self.assertEqual(report["printer"]["nozzle"]["diameter_mm"], 0.4)
        self.assertEqual(report["fans"]["part"], 0)
        self.assertEqual(report["fans"]["auxiliary"], 60)

        self.now += 20
        self.send(
            {
                "bed_temper": 50,
                "device": {"airduct": {"parts": [{"id": 16, "state": 72}]}},
            }
        )
        self.assertEqual(self.snapshot()["job"], report["job"])
        self.assertEqual(self.snapshot()["fans"]["part"], 72)
        self.send({"ams": {"tray_now": 255}})
        self.assertIsNone(self.snapshot()["job"]["active_filament"])
        self.now += 10
        self.assertIsNone(self.snapshot()["job"]["estimated_finish_at"])
        self.assertIsNone(self.snapshot()["job"]["phase"])
        self.assertIsNone(self.snapshot()["fans"]["auxiliary"])
        self.assertEqual(self.snapshot()["fans"]["part"], 72)

    def test_dual_extruder_switches_nozzle_and_filament_together(self):
        self.send(
            {
                "gcode_state": "RUNNING",
                "device": {
                    "extruder": {
                        "state": 16,
                        "info": [
                            {"id": 0, "hnow": 254, "snow": 65280},
                            {"id": 1, "hnow": 0, "snow": 0},
                        ],
                    },
                    "nozzle": {
                        "info": [
                            {"id": 0, "diameter": 0.4, "type": "HS00"},
                            {"id": 1, "diameter": 0.6, "type": "HS01"},
                        ]
                    },
                },
                "ams": {"ams": [{"id": 0, "tray": [{"id": 0, "tray_type": "PLA"}]}]},
            }
        )
        self.assertEqual(
            self.snapshot()["printer"]["nozzle"],
            {
                "side": "left",
                "diameter_mm": 0.6,
                "material": "hardened_steel",
            },
        )
        self.assertEqual(
            self.snapshot()["job"]["active_filament"], {"unit_id": "0", "slot_id": "0"}
        )
        self.send({"device": {"extruder": {"state": 0}}})
        self.assertEqual(self.snapshot()["printer"]["nozzle"]["side"], "right")
        self.assertEqual(self.snapshot()["job"]["active_filament"], {"external": True})
        self.send({"gcode_state": "IDLE", "ams": {"tray_now": 0}})
        self.assertIsNone(self.snapshot()["job"]["active_filament"])

    def test_dual_extruder_keeps_the_ams_id_when_the_slot_number_is_reused(self):
        self.send(
            {
                "gcode_state": "RUNNING",
                "device": {"extruder": {"state": 16, "info": [{"id": 1, "snow": 0}]}},
                "ams": {
                    "ams": [
                        {"id": unit, "tray": [{"id": 0, "tray_type": "PETG"}]}
                        for unit in (0, 1, 128)
                    ]
                },
            }
        )

        def active():
            return self.snapshot()["job"]["active_filament"]

        self.assertEqual(active(), {"unit_id": "0", "slot_id": "0"})
        for unit in (1, 128):
            self.send(
                {"device": {"extruder": {"info": [{"id": 1, "snow": str(unit * 256)}]}}}
            )
            self.assertEqual(active(), {"unit_id": str(unit), "slot_id": "0"})
        self.send({"device": {"extruder": {"info": [{"id": 1, "snow": 0xFEFF}]}}})
        self.assertIsNone(active())

    def test_job_lifecycle_and_unknown_states(self):
        self.send(
            {
                "gcode_state": "RUNNING",
                "job_id": "synthetic-job-a",
                "subtask_name": "A",
                "mc_percent": 100,
                "mc_remaining_time": 0,
            }
        )
        self.assertEqual(self.snapshot()["printer"]["state"], "printing")
        self.send({"gcode_state": "FINISH"})
        self.assertEqual(self.snapshot()["job"]["name"], "A")
        self.send({"gcode_state": "RUNNING", "subtask_name": "B"})
        self.assertIsNone(self.snapshot()["job"]["progress_percent"])
        self.send({"mc_percent": 25})
        self.send({"job_id": "synthetic-job-c"})
        # Identity was reset by the observed lifecycle boundary; subsequent IDs
        # are session-local comparison hints, never persistent job registrations.
        self.send({"job_id": "synthetic-job-d"})
        self.assertIsNone(self.snapshot()["job"]["name"])
        self.send({"gcode_state": "IDLE", "subtask_name": "stale", "mc_percent": 100})
        self.assertTrue(all(v is None for v in self.snapshot()["job"].values()))
        self.send({"gcode_state": "UNVERIFIED_STATE"})
        self.assertEqual(self.snapshot()["printer"]["state"], "unknown")

    def test_no_sensitive_fields_or_other_message_types(self):
        sentinel = "SENSITIVE-SYNTHETIC-SENTINEL"
        self.state.ingest(
            json.dumps(
                {
                    "liveview": {"password": sentinel},
                    "system": {"error": sentinel},
                    "info": {"serial": sentinel},
                    "print": {
                        "gcode_state": "RUNNING",
                        "tag_uid": sentinel,
                        "tray_uuid": sentinel,
                        "job_id": sentinel,
                    },
                }
            ).encode()
        )
        self.assertNotIn(sentinel, json.dumps(self.snapshot()))
        before = self.snapshot()
        self.assertEqual(
            self.state.ingest(
                json.dumps({"liveview": {"password": sentinel}}).encode()
            ),
            "ignored",
        )
        self.assertEqual(self.snapshot(), before)

    def test_malformed_and_oversized_input(self):
        for payload in (
            b"{",
            b"\xff",
            b"[]",
            b"null",
            b'{"print":{"mc_percent":NaN}}',
            b"[" * 2000,
            b" " * (MAX_PAYLOAD + 1),
            "not-bytes",
        ):
            with self.subTest(payload_type=type(payload).__name__):
                self.assertEqual(self.state.ingest(payload), "invalid")
        self.assertEqual(self.state.ingest(b'{"print":{}}'), "ignored")
        self.assertTrue(self.snapshot()["connection"]["stale"])

    def test_invalid_fields_do_not_refresh_or_replace_valid_readings(self):
        self.send({"mc_percent": 20})
        self.now += 20
        self.assertEqual(self.send({"mc_percent": "bad"}), "ignored")
        self.assertEqual(self.snapshot()["job"]["progress_percent"], 20)
        self.now += 10
        self.assertTrue(self.snapshot()["connection"]["stale"])

    def test_numeric_validation_and_color(self):
        for value in (True, -1, "nan", "inf", {}, [], 101):
            self.assertIsNone(number(value, 100))
        self.assertIsNone(number(1.5, 100, True))
        self.assertEqual(color("aabbcc00"), "#AABBCC")
        for value in (None, "#ffffff", "javascript:alert(1)", "GG000000"):
            self.assertIsNone(color(value))

    def test_freshness_is_per_field_and_monotonic(self):
        self.send({"mc_percent": 10, "nozzle_temper": 200})
        self.now += 29
        self.send({"bed_temper": 70})
        self.now += 1
        snap = self.snapshot()
        self.assertFalse(snap["connection"]["stale"])
        self.assertIsNone(snap["job"]["progress_percent"])
        self.assertIsNone(snap["temperatures"]["nozzle"]["current"])
        self.assertEqual(snap["temperatures"]["bed"]["current"], 70)
        self.assertTrue(self.state.snapshot("disconnected")["connection"]["stale"])
        self.now += 30
        self.assertTrue(self.snapshot()["connection"]["stale"])

    def test_reconnect_requires_fresh_report_and_discards_old_fields(self):
        self.send({"gcode_state": "FINISH", "mc_percent": 100})
        self.state.new_session()
        self.assertTrue(self.snapshot()["connection"]["stale"])
        self.send({"nozzle_temper": 20})
        self.assertFalse(self.snapshot()["connection"]["stale"])
        self.assertEqual(self.snapshot()["printer"]["state"], "unknown")
        self.assertIsNone(self.snapshot()["job"]["progress_percent"])

    def test_ams_partial_empty_null_and_single_slot(self):
        self.send(
            {
                "ams": {
                    "ams": [
                        {
                            "id": "0",
                            "temp": "36.5",
                            "humidity": "5",
                            "tray": [
                                {
                                    "id": "0",
                                    "tray_type": "PETG",
                                    "tray_sub_brands": "Synthetic PETG",
                                    "tray_color": "000000FF",
                                    "remain": "94",
                                    "tag_uid": "SECRET",
                                },
                                {"id": "1", "tray_type": ""},
                            ],
                        },
                        {
                            "id": "128",
                            "tray": [{"id": "0", "tray_type": "PLA", "remain": 0}],
                        },
                    ]
                }
            }
        )
        units = self.snapshot()["ams_units"]
        self.assertEqual(len(units), 2)
        self.assertEqual(units[0]["humidity_level"], 5)
        self.assertIsNone(units[1]["model"])
        self.assertEqual(len(units[1]["slots"]), 1)
        self.assertEqual(units[1]["slots"][0]["remaining_percent"], 0)
        self.assertFalse(units[0]["slots"][1]["occupied"])
        self.send({"ams": {"ams": [{"id": "0", "tray": [{"id": "0", "remain": 90}]}]}})
        self.assertEqual(
            self.snapshot()["ams_units"][0]["slots"][0]["material"], "PETG"
        )
        self.send(
            {"ams": {"ams": [{"id": "0", "tray": [{"id": "0", "tray_type": ""}]}]}}
        )
        slot = self.snapshot()["ams_units"][0]["slots"][0]
        self.assertFalse(slot["occupied"])
        self.assertIsNone(slot["description"])
        self.assertIsNone(slot["remaining_percent"])
        self.send({"ams": {"ams": []}})
        self.assertEqual(self.snapshot()["ams_units"], [])

    def test_ams_relative_humidity_is_separate_validated_and_expires(self):
        def report(raw):
            self.send(
                {"ams": {"ams": [{"id": "0", "humidity": "5", "humidity_raw": raw}]}}
            )
            return self.snapshot()["ams_units"][0]

        for raw in ("28", 0, 100):
            unit = report(raw)
            self.assertEqual(unit["humidity_percent"], float(raw))
            self.assertEqual(unit["humidity_level"], 5)
        for raw in (None, True, -1, 101, "invalid", "NaN"):
            self.assertIsNone(report(raw)["humidity_percent"])
        report(28)
        self.send({"ams": {"ams": [{"id": "0", "temp": 30}]}})
        self.assertEqual(self.snapshot()["ams_units"][0]["humidity_percent"], 28)
        self.now += 31
        self.send({"ams": {"ams": [{"id": "0", "humidity": "5"}]}})
        self.assertIsNone(self.snapshot()["ams_units"][0]["humidity_percent"])

    def test_ams_missing_units_expire_and_cache_is_bounded(self):
        for index in range(100):
            self.send({"ams": {"ams": [{"id": index, "tray": [{"id": 0}]}]}})
        self.assertLessEqual(len(self.state.units), 16)
        self.now += 31
        self.send({"ams": {"ams": [{"id": "128", "tray": []}]}})
        self.assertEqual([u["id"] for u in self.snapshot()["ams_units"]], ["128"])

    def test_snapshot_cannot_mutate_private_state(self):
        self.send({"subtask_name": "Synthetic job"})
        value = self.snapshot()
        value["job"]["name"] = "changed"
        self.assertEqual(self.snapshot()["job"]["name"], "Synthetic job")

    def test_invalid_state_does_not_refresh_telemetry(self):
        self.send({"gcode_state": "RUNNING"})
        self.now += 20
        self.assertEqual(self.send({"gcode_state": {"unexpected": True}}), "ignored")
        self.now += 10
        self.assertTrue(self.snapshot()["connection"]["stale"])

    def test_expired_slot_ids_do_not_exhaust_capacity(self):
        self.send(
            {
                "ams": {
                    "ams": [
                        {
                            "id": 0,
                            "tray": [{"id": n, "tray_type": "PLA"} for n in range(16)],
                        }
                    ]
                }
            }
        )
        self.now += 29
        self.send({"ams": {"ams": [{"id": 0, "temp": 25}]}})
        self.now += 2
        self.send(
            {"ams": {"ams": [{"id": 0, "tray": [{"id": 99, "tray_type": "PETG"}]}]}}
        )
        self.assertEqual(
            [slot["id"] for slot in self.snapshot()["ams_units"][0]["slots"]], ["99"]
        )


class PrinterStatusApiTest(unittest.TestCase):
    def test_api_read_only_disabled_offline_and_normalized(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        service = PrinterService({})
        server.printer_service = service
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            url = f"http://127.0.0.1:{server.server_port}/api/printers/status"
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(url) as response:
                self.assertEqual(
                    json.load(response), {"enabled": False, "printers": []}
                )
                self.assertEqual(response.headers["Cache-Control"], "no-store")
            service._enabled = True
            service._set("connected")
            service._receive(
                b'{"print":{"gcode_state":"RUNNING","mc_percent":64,"serial":"DO-NOT-EXPOSE"}}'
            )
            with opener.open(url) as response:
                data = json.load(response)
                self.assertEqual(data["printers"][0]["job"]["progress_percent"], 64)
                self.assertNotIn("DO-NOT-EXPOSE", json.dumps(data))
            service._set("disconnected")
            with opener.open(url) as response:
                self.assertTrue(
                    json.load(response)["printers"][0]["connection"]["stale"]
                )
        finally:
            server.shutdown()
            server.server_close()
            worker.join()

    def test_transport_routes_only_expected_topic(self):
        from src.bambu_transport import BambuTransport

        receiver = []
        owner = SimpleNamespace(
            _report="device/SYNTHETIC/report", _on_report=receiver.append
        )
        for topic in ("device/OTHER/report", "device/SYNTHETIC/report"):
            BambuTransport._message(
                owner,
                None,
                None,
                SimpleNamespace(topic=topic, payload=b'{"print":{"mc_percent":0}}'),
            )
        self.assertEqual(len(receiver), 1)
        service = PrinterService({})
        with patch.object(service, "_log_event") as log:
            service._receive(b"invalid-secret-payload")
            log.assert_called_once_with("payload_rejected")
