"""Single-spool consumption and undo rules; project lines are managed as a whole."""

import math
from decimal import Decimal


def change_remaining(conn, identity, restored=0, consumed=0):
    """Apply a stock change inside the caller's write transaction."""
    spool = conn.execute(
        "SELECT remaining,weight FROM filaments WHERE id=?", (identity,)
    ).fetchone()
    if spool is None:
        return False

    current = Decimal(str(spool["remaining"]))
    weight = spool["weight"]
    # Work in decimal grams. Allow a few units of float rounding at the bounds
    # so balances written by older versions can still be spent or restored.
    remaining = current + Decimal(str(restored)) - Decimal(str(consumed))
    maximum = Decimal(str(weight))
    rounding = Decimal(
        str(4 * max(math.ulp(current), math.ulp(restored), math.ulp(consumed)))
    )
    if remaining != current and abs(remaining) <= rounding:
        remaining = Decimal(0)
    if maximum < remaining <= maximum + Decimal(str(4 * math.ulp(weight))):
        remaining = maximum
    if not 0 <= remaining <= maximum:
        return False

    value = float(remaining)
    updated = conn.execute(
        """UPDATE filaments SET remaining=?,
        active_slot=CASE WHEN ?=0 THEN '' ELSE active_slot END
        WHERE id=? AND remaining=? AND weight=?""",
        (value, value, identity, spool["remaining"], weight),
    )
    return updated.rowcount == 1


def register_consumption(conn, identity, payload):
    """Deduct weight and record consumption in the same transaction."""
    if not isinstance(payload, dict) or set(payload) - {
        "grams",
        "note",
    }:
        raise ValueError("Ugyldig forbrugsregistrering.")
    grams = payload.get("grams")
    note = payload.get("note", "")
    if type(grams) not in (int, float) or not math.isfinite(grams) or grams <= 0:
        raise ValueError("Forbrug skal være et positivt antal gram.")
    if not isinstance(note, str) or len(note) > 5000:
        raise ValueError("Noten må højst være 5000 tegn.")
    if not change_remaining(conn, identity, consumed=grams):
        raise ValueError("Forbruget overstiger spolens restvægt.")
    conn.execute(
        "INSERT INTO consumption (filament_id, grams, note) VALUES (?, ?, ?)",
        (identity, grams, note.strip()),
    )


def undo_consumption(conn, entry):
    """Restore weight only if it still fits within the original spool weight."""
    if entry["print_id"] is not None or entry["waste_id"] is not None:
        raise ValueError(
            "Slet hele printet eller spildregistreringen for at gendanne materialeforbruget."
        )
    if not change_remaining(conn, entry["filament_id"], entry["grams"]):
        raise ValueError(
            "Kan ikke gendanne vægten. Kontrollér spolens restvægt og oprindelige vægt, som kan være ændret manuelt."
        )
    conn.execute("DELETE FROM consumption WHERE id=?", (entry["id"],))


def replace_consumption_lines(conn, items, previous, note, parent_column, parent_id):
    """Apply deltas in the caller's transaction; parent columns are application-owned."""
    if parent_column not in {"print_id", "waste_id"}:
        raise ValueError("Ugyldig registrering.")
    if not isinstance(items, list) or not 1 <= len(items) <= 100:
        raise ValueError("Tilføj mellem 1 og 100 spoler.")
    seen = set()
    for item in items:
        if not isinstance(item, dict) or set(item) != {"filament_id", "grams"}:
            raise ValueError("Ugyldig spolelinje.")
        identity, grams = item["filament_id"], item["grams"]
        if type(identity) is not int or identity in seen:
            raise ValueError("Vælg hver spole én gang.")
        seen.add(identity)
        if type(grams) not in (int, float) or not math.isfinite(grams) or grams <= 0:
            raise ValueError("Forbrug skal være et positivt antal gram.")
        # Apply only the difference on edits; restoring the full old amount first
        # could exceed a spool weight that has since been corrected manually.
        if not change_remaining(conn, identity, previous.pop(identity, 0), grams):
            raise ValueError(
                "En af de valgte spoler findes ikke eller har ikke nok filament."
            )
        conn.execute(
            f"INSERT INTO consumption (filament_id, grams, note, {parent_column}) VALUES (?, ?, ?, ?)",
            (identity, grams, note, parent_id),
        )

    # Removed lines return their consumption to the original spool in this transaction.
    for identity, grams in previous.items():
        if not change_remaining(conn, identity, grams):
            raise ValueError(
                "Kan ikke gendanne spolens restvægt. Kontrollér dens oprindelige vægt."
            )
