"""Explicit, signed color-only inventory synchronization. No MQTT commands."""

import hashlib
import hmac
import json
import re
import secrets
import time

KEY = secrets.token_bytes(32)
ERROR = "Sammenligningen er ændret eller udløbet. Hent en ny sammenligning."


class SyncConflict(ValueError):
    """The approved preview no longer matches current inventory or telemetry."""


def fresh(snapshot):
    if (
        snapshot["connection"]["status"] != "connected"
        or snapshot["connection"]["stale"]
    ):
        raise SyncConflict(
            "Printerdata er ikke friske. Vent på forbindelsen og prøv igen."
        )


def mappings(conn, payload):
    if not isinstance(payload, list) or not 1 <= len(payload) <= 16:
        raise ValueError("Vælg AMS-enheder og tilhørende lokationer.")
    result, units, locations = [], set(), set()
    for item in payload:
        if not isinstance(item, dict) or set(item) != {"unit_id", "location_id"}:
            raise ValueError("Vælg AMS-enheder og tilhørende lokationer.")
        unit, location = item["unit_id"], item["location_id"]
        if not isinstance(unit, str) or not re.fullmatch(r"[0-9]{1,3}", unit):
            raise ValueError("Vælg AMS-enheder og tilhørende lokationer.")
        if (
            type(location) is not int
            or location < 1
            or unit in units
            or location in locations
        ):
            raise ValueError("Hver AMS og lokation må kun vælges én gang.")
        place = conn.execute(
            "SELECT id,name,kind FROM locations WHERE id=?", (location,)
        ).fetchone()
        if not place or place["kind"] not in {"ams_2_pro", "ams_ht"}:
            raise ValueError("Vælg en AMS-lokation fra Lager.")
        result.append((unit, dict(place)))
        units.add(unit)
        locations.add(location)
    return result


def signature(row):
    return hmac.new(
        KEY,
        json.dumps(row, sort_keys=True, separators=(",", ":")).encode(),
        hashlib.sha256,
    ).hexdigest()


def source_slots(snapshot):
    return {
        (unit["id"], slot["id"]): slot
        for unit in snapshot["ams_units"]
        for slot in unit["slots"]
    }


def compare(conn, snapshot, payload):
    fresh(snapshot)
    places = mappings(conn, payload)
    slots = source_slots(snapshot)
    rows = []
    for unit_id, place in places:
        count = 4 if place["kind"] == "ams_2_pro" else 1
        if not any(key[0] == unit_id for key in slots):
            raise SyncConflict(ERROR)
        # Never silently discard a printer slot through a too-small mapping.
        if any(
            not slot.isascii() or not slot.isdigit() or int(slot) >= count
            for unit, slot in slots
            if unit == unit_id
        ):
            raise ValueError("AMS-enhedens slots passer ikke til lokationen.")
        for index in range(count):
            source = slots.get((unit_id, str(index)))
            spool = conn.execute(
                "SELECT id,name,color_hex,material,archived FROM filaments WHERE location_id=? AND location_slot=?",
                (place["id"], index + 1),
            ).fetchone()
            row = {
                "profile_context": snapshot.get("profile_context"),
                "unit_id": unit_id,
                "slot_id": str(index),
                "location_id": place["id"],
                "location_kind": place["kind"],
                "location_name": place["name"],
                "location_slot": index + 1,
                "filament_id": spool["id"] if spool else None,
                "filament_name": spool["name"] if spool else None,
                "expected_color": spool["color_hex"] if spool else None,
                "inventory_material": spool["material"] if spool else None,
                "reported_color": source.get("color") if source else None,
                "reported_material": source.get("material") if source else None,
                "occupied": source.get("occupied") if source else None,
                "issued_at": int(time.time()),
            }
            row["selectable"] = bool(
                spool
                and not spool["archived"]
                and source
                and source.get("occupied") is True
                and isinstance(row["reported_color"], str)
                and re.fullmatch(r"#[0-9A-Fa-f]{6}", row["reported_color"])
                and row["reported_color"].lower()
                != (row["expected_color"] or "").lower()
            )
            row["token"] = signature(row)
            rows.append(row)
    return {"rows": rows}


def apply_colors(conn, snapshot, payload):
    fresh(snapshot)
    context = snapshot.get("profile_context")
    if context is not None:
        # A profile commit can precede its worker replacement. Reject approvals
        # from that old worker even in this short handover window.
        active = conn.execute(
            "SELECT id,revision FROM printer_profiles WHERE enabled=1"
        ).fetchone()
        if active is None or context != [active["id"], active["revision"]]:
            raise SyncConflict(ERROR)
    if (
        not isinstance(payload, dict)
        or set(payload) != {"rows"}
        or not isinstance(payload["rows"], list)
        or not 1 <= len(payload["rows"]) <= 64
    ):
        raise ValueError("Vælg mindst én farveændring.")
    slots = source_slots(snapshot)
    seen = set()
    validated = []
    for supplied in payload["rows"]:
        if not isinstance(supplied, dict) or not isinstance(supplied.get("token"), str):
            raise SyncConflict(ERROR)
        row = dict(supplied)
        token = row.pop("token")
        if (
            not hmac.compare_digest(token, signature(row))
            or row.get("selectable") is not True
            or row.get("profile_context") != snapshot.get("profile_context")
        ):
            raise SyncConflict(ERROR)
        if not 0 <= time.time() - row["issued_at"] <= 120 or row["filament_id"] in seen:
            raise SyncConflict(ERROR)
        seen.add(row["filament_id"])
        source = slots.get((row["unit_id"], row["slot_id"]))
        place = conn.execute(
            "SELECT kind FROM locations WHERE id=?", (row["location_id"],)
        ).fetchone()
        spool = conn.execute(
            "SELECT * FROM filaments WHERE location_id=? AND location_slot=?",
            (row["location_id"], row["location_slot"]),
        ).fetchone()
        if (
            not place
            or place["kind"] != row["location_kind"]
            or not spool
            or spool["archived"]
            or spool["id"] != row["filament_id"]
            or spool["color_hex"] != row["expected_color"]
            or spool["material"] != row["inventory_material"]
        ):
            raise SyncConflict(ERROR)
        if (
            not source
            or source.get("occupied") is not True
            or source.get("color") != row["reported_color"]
            or source.get("material") != row["reported_material"]
        ):
            raise SyncConflict(ERROR)
        validated.append(row)
    # Validate the entire selection before performing any write.
    for row in validated:
        conn.execute(
            "UPDATE filaments SET color_hex=? WHERE id=?",
            (row["reported_color"], row["filament_id"]),
        )
