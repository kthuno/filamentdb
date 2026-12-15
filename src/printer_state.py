"""Bounded, allowlisted Bambu telemetry cache. Never owns inventory or raw reports."""

import copy
import json
import math
import re
import time
from datetime import UTC, datetime

MAX_PAYLOAD = 256 * 1024
FRESH_SECONDS = 30
MAX_UNITS = 16
MAX_SLOTS = 16
MISSING = object()
STATES = {"RUNNING": "printing", "FINISH": "finished", "IDLE": "idle"}


def number(value, maximum, integer=False):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return None
    try:
        result = float(value)
    except (ValueError, OverflowError):
        return None
    if not math.isfinite(result) or not 0 <= result <= maximum:
        return None
    if integer and not result.is_integer():
        return None
    return int(result) if integer else result


def text(value, limit=200):
    if not isinstance(value, str) or len(value) > limit:
        return None
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        return None
    return value


def identity(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        value = str(value)
    if isinstance(value, str) and re.fullmatch(r"\d{1,3}", value):
        return str(int(value))
    return None


def color(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9a-fA-F]{8}", value):
        return "#" + value[:6].upper()
    return None


def reject_constant(value):
    raise ValueError("invalid_json_constant")


class PrinterState:
    """Called under the service lock; all exported values are detached copies.

    Per-field monotonic timestamps prevent unrelated partial reports refreshing
    old measurements. Raw job identifiers are retained only as bounded private
    comparison values and never included in the public snapshot.
    """

    def __init__(self, clock=time.monotonic, wall_clock=time.time):
        self.clock = clock
        self.wall_clock = wall_clock
        self.fields = {}
        self.units = {}
        self.job_identity = {}
        self.last_report = None
        self.last_updated = None
        self.session = 0

    def new_session(self):
        self.session += 1
        self.last_report = None
        self.job_identity.clear()

    def put(self, target, key, value):
        target[key] = (value, self.clock(), self.session)

    def store(self, target, key, raw, convert):
        value = convert(raw) if raw is not None else None
        if raw is not None and value is None:
            return False
        self.put(target, key, value)
        return True

    def get(self, target, key):
        entry = target.get(key)
        if entry is None:
            return None
        value, stamp, session = entry
        if session != self.session or self.clock() - stamp >= FRESH_SECONDS:
            return None
        return copy.deepcopy(value)

    def ingest(self, payload):
        if not isinstance(payload, bytes) or len(payload) > MAX_PAYLOAD:
            return "invalid"
        try:
            message = json.loads(payload, parse_constant=reject_constant)
        except (ValueError, UnicodeError, RecursionError):
            return "invalid"
        if not isinstance(message, dict):
            return "invalid"
        report = message.get("print")
        if not isinstance(report, dict):
            return "ignored"
        # Other top-level types, including info and liveview, are never retained.
        changed = self.update_print(report)
        if changed:
            self.last_report = self.clock()
            self.last_updated = datetime.fromtimestamp(
                self.wall_clock(), UTC
            ).isoformat()
        return "updated" if changed else "ignored"

    def update_print(self, report):
        changed = False
        current_identity = {}
        for key in ("job_id", "subtask_id", "subtask_name"):
            if key in report:
                current_identity[key] = text(report[key], 200)
        new_job = any(
            key in self.job_identity and value != self.job_identity[key]
            for key, value in current_identity.items()
            if value is not None
        )
        if new_job or report.get("subtask_name", MISSING) is None:
            self.clear_job()
        if "gcode_state" in report and (
            report["gcode_state"] is None or isinstance(report["gcode_state"], str)
        ):
            raw = report["gcode_state"]
            state = STATES.get(raw, "unknown") if isinstance(raw, str) else "unknown"
            previous = self.get(self.fields, "state")
            if state == "idle" or (state == "printing" and previous == "finished"):
                self.clear_job()
            self.put(self.fields, "state", state)
            changed = True
        self.job_identity.update(current_identity)
        job_fields = {
            "subtask_name": ("name", lambda v: text(v)),
            "mc_percent": ("progress_percent", lambda v: number(v, 100)),
            "mc_remaining_time": (
                "remaining_minutes",
                lambda v: number(v, 1000000, True),
            ),
            "layer_num": ("current_layer", lambda v: number(v, 10000000, True)),
            "total_layer_num": ("total_layers", lambda v: number(v, 10000000, True)),
        }
        if self.get(self.fields, "state") != "idle":
            for source, (key, convert) in job_fields.items():
                if source in report:
                    changed = (
                        self.store(self.fields, "job_" + key, report[source], convert)
                        or changed
                    )
        for source, target in {
            "nozzle_temper": "nozzle_current",
            "nozzle_target_temper": "nozzle_target",
            "bed_temper": "bed_current",
            "bed_target_temper": "bed_target",
        }.items():
            if source in report:
                changed = (
                    self.store(
                        self.fields, target, report[source], lambda v: number(v, 500)
                    )
                    or changed
                )
        device = report.get("device", MISSING)
        if device is None:
            self.put(self.fields, "chamber_current", None)
            changed = True
        elif isinstance(device, dict):
            ctc = device.get("ctc")
            info = ctc.get("info") if isinstance(ctc, dict) else None
            if isinstance(info, dict) and "temp" in info:
                changed = (
                    self.store(
                        self.fields,
                        "chamber_current",
                        info["temp"],
                        lambda v: number(v, 500),
                    )
                    or changed
                )
        ams = report.get("ams", MISSING)
        if ams is None:
            self.units.clear()
            changed = True
        elif isinstance(ams, dict) and "ams" in ams:
            changed = self.update_units(ams["ams"]) or changed
        return changed

    def clear_job(self):
        for key in list(self.fields):
            if key.startswith("job_"):
                del self.fields[key]
        self.job_identity.clear()

    def update_units(self, values):
        if values is None or values == []:
            self.units.clear()
            return True
        if not isinstance(values, list) or len(values) > MAX_UNITS:
            return False
        changed = False
        for value in values:
            if not isinstance(value, dict):
                continue
            unit_id = identity(value.get("id"))
            if unit_id is None:
                continue
            # Bound ID churn, and discard expired entries before admitting new IDs.
            self.units = {k: v for k, v in self.units.items() if self.get(v, "present")}
            if unit_id not in self.units and len(self.units) >= MAX_UNITS:
                continue
            unit = self.units.setdefault(unit_id, {})
            self.put(unit, "present", True)
            changed = True
            for source, target, maximum in (
                ("temp", "temperature", 150),
                ("humidity", "humidity_level", 100),
                ("humidity_raw", "humidity_percent", 100),
            ):
                if source in value:
                    self.put(unit, target, number(value[source], maximum))
            trays = value.get("tray", MISSING)
            if trays is None or trays == []:
                unit["slots"] = {}
            elif isinstance(trays, list) and len(trays) <= MAX_SLOTS:
                slots = unit.setdefault("slots", {})
                expired = [
                    key for key, slot in slots.items() if not self.get(slot, "present")
                ]
                for key in expired:
                    del slots[key]
                for tray in trays:
                    if not isinstance(tray, dict):
                        continue
                    slot_id = identity(tray.get("id"))
                    if slot_id is None or (
                        slot_id not in slots and len(slots) >= MAX_SLOTS
                    ):
                        continue
                    slot = slots.setdefault(slot_id, {})
                    changed_spool = any(
                        source in tray
                        and self.get(slot, target) is not None
                        and convert(tray[source]) != self.get(slot, target)
                        for source, target, convert in (
                            ("tray_type", "material", text),
                            ("tray_sub_brands", "description", text),
                            ("tray_color", "color", color),
                        )
                    )
                    if changed_spool:
                        slot.clear()
                    self.put(slot, "present", True)
                    if tray.get("tray_type", MISSING) in ("", None):
                        slot.clear()
                        self.put(slot, "present", True)
                        self.put(
                            slot, "occupied", False if tray["tray_type"] == "" else None
                        )
                        continue
                    for source, target, convert in (
                        ("tray_type", "material", text),
                        ("tray_sub_brands", "description", text),
                        ("tray_color", "color", color),
                        ("remain", "remaining_percent", lambda v: number(v, 100)),
                    ):
                        if source in tray:
                            self.put(slot, target, convert(tray[source]))
                    if "tray_type" in tray:
                        material = text(tray["tray_type"])
                        self.put(slot, "occupied", True if material else None)
        return changed

    def snapshot(self, status):
        stale = (
            status != "connected"
            or self.last_report is None
            or self.clock() - self.last_report >= FRESH_SECONDS
        )
        ams_units = []
        for unit_id, unit in self.units.items():
            if not self.get(unit, "present"):
                continue
            slots = []
            for slot_id, slot in unit.get("slots", {}).items():
                if self.get(slot, "present"):
                    slots.append(
                        {
                            "id": slot_id,
                            **{
                                key: self.get(slot, key)
                                for key in (
                                    "occupied",
                                    "material",
                                    "description",
                                    "color",
                                    "remaining_percent",
                                )
                            },
                        }
                    )
            ams_units.append(
                {
                    "id": unit_id,
                    "model": None,
                    "temperature": self.get(unit, "temperature"),
                    "humidity_level": self.get(unit, "humidity_level"),
                    "humidity_percent": self.get(unit, "humidity_percent"),
                    "slots": slots,
                }
            )
        return {
            "id": "primary",
            "connection": {
                "status": status,
                "last_updated_at": self.last_updated,
                "stale": stale,
            },
            "printer": {
                "model": None,
                "firmware_version": None,
                "state": self.get(self.fields, "state") or "unknown",
            },
            "job": {
                key: self.get(self.fields, "job_" + key)
                for key in (
                    "name",
                    "progress_percent",
                    "remaining_minutes",
                    "current_layer",
                    "total_layers",
                )
            },
            "temperatures": {
                "nozzle": {
                    key: self.get(self.fields, "nozzle_" + key)
                    for key in ("current", "target")
                },
                "bed": {
                    key: self.get(self.fields, "bed_" + key)
                    for key in ("current", "target")
                },
                "chamber": {"current": self.get(self.fields, "chamber_current")},
            },
            "ams_units": ams_units,
        }
