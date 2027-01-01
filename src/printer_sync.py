"""Reviewed AMS color and spool placement synchronization. No MQTT commands."""

import hashlib
import hmac
import json
import re
import secrets
import time

from .locations import assign_location_content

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
                "SELECT id,name,color_hex,material,archived,catalog_id FROM filaments WHERE location_id=? AND location_slot=?",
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
                "catalog_linked": bool(spool and spool["catalog_id"]),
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
                and not row["catalog_linked"]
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


def check_profile(conn, snapshot):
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


def apply_colors(conn, snapshot, payload):
    check_profile(conn, snapshot)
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
            or spool["catalog_id"] is not None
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


def apply_placements(conn, snapshot, payload):
    """Apply one reviewed AMS layout in the caller's write transaction."""
    check_profile(conn, snapshot)
    changes = payload.get("changes") if isinstance(payload, dict) else None
    if not isinstance(changes, list) or not 1 <= len(changes) <= 4:
        raise SyncConflict(ERROR)
    if any(
        not isinstance(change, dict) or not isinstance(change.get("row"), dict)
        for change in changes
    ):
        raise SyncConflict(ERROR)

    first = changes[0]["row"]
    location = first.get("location_id")
    unit = first.get("unit_id")
    current_rows = compare(
        conn, snapshot, [{"unit_id": unit, "location_id": location}]
    )["rows"]
    current = {row["location_slot"]: row for row in current_rows}
    targets = {}
    sources = {}
    for change in changes:
        approved = change["row"]
        slot = approved.get("location_slot")
        issued = approved.get("issued_at")
        token = approved.get("token")
        if (
            type(slot) is not int
            or slot not in current
            or slot in targets
            or type(issued) is not int
            or not 0 <= time.time() - issued <= 120
            or not isinstance(token, str)
            or not re.fullmatch(r"[a-f0-9]{64}", token)
        ):
            raise SyncConflict(ERROR)
        row = dict(current[slot], issued_at=issued)
        del row["token"]
        if not hmac.compare_digest(token, signature(row)):
            raise SyncConflict(ERROR)
        selected = change.get("filament_id")
        if (
            "filament_id" not in change
            or (row["occupied"] is not (selected is not None))
            or selected == row["filament_id"]
        ):
            raise SyncConflict(ERROR)
        if selected is not None:
            if type(selected) is not int or selected < 1 or selected in sources:
                raise SyncConflict(ERROR)
            spool = conn.execute(
                "SELECT location_id, location_slot FROM filaments WHERE id=? AND archived=0",
                (selected,),
            ).fetchone()
            if spool is None or change.get("source") != [
                spool["location_id"],
                spool["location_slot"],
            ]:
                raise SyncConflict(ERROR)
            sources[selected] = spool
        targets[slot] = selected

    if any(
        spool["location_id"] == location and spool["location_slot"] not in targets
        for spool in sources.values()
    ):
        raise SyncConflict(ERROR)

    # Release the reviewed occupants before assigning so two rolls can swap slots.
    for slot in targets:
        assign_location_content(
            conn,
            location,
            {
                "slot": slot,
                "filament_id": None,
                "expected_filament_id": current[slot]["filament_id"],
            },
        )
    for slot, selected in targets.items():
        if selected is not None:
            assign_location_content(
                conn,
                location,
                {
                    "slot": slot,
                    "filament_id": selected,
                    "expected_filament_id": None,
                },
            )
