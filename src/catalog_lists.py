"""Named lists of references to catalog variants."""

import csv
import io

from .catalog import catalog_groups

CSV_FIELDS = ("id", "sku", "product", "material", "color_name", "weight", "product_url")


def initialize_catalog_lists(conn, mysql=False):
    identity = (
        "BIGINT PRIMARY KEY AUTO_INCREMENT"
        if mysql
        else "INTEGER PRIMARY KEY AUTOINCREMENT"
    )
    conn.execute(f"""CREATE TABLE IF NOT EXISTS catalog_lists (
        id {identity}, name VARCHAR(100) NOT NULL
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS catalog_list_items (
        list_id BIGINT NOT NULL,
        catalog_id VARCHAR(32) NOT NULL,
        PRIMARY KEY (list_id, catalog_id),
        FOREIGN KEY (list_id) REFERENCES catalog_lists(id) ON DELETE CASCADE,
        FOREIGN KEY (catalog_id) REFERENCES filament_catalog(id)
    )""")


def list_items(conn, list_id=None):
    query = "SELECT id, name FROM catalog_lists"
    lists = [
        dict(row, items=[])
        for row in conn.execute(
            query + (" WHERE id=?" if list_id is not None else " ORDER BY name,id"),
            (list_id,) if list_id is not None else (),
        )
    ]
    if not lists:
        return lists
    by_id = {entry["id"]: entry for entry in lists}
    links = conn.execute(
        "SELECT list_id, catalog_id FROM catalog_list_items"
        + (" WHERE list_id=?" if list_id is not None else ""),
        (list_id,) if list_id is not None else (),
    ).fetchall()
    variants = {alias: row for row in catalog_groups(conn) for alias in row["aliases"]}
    for row in links:
        if row["list_id"] in by_id:
            variant = variants[row["catalog_id"]]
            item = {key: variant[key] for key in CSV_FIELDS}
            item["color_hexes"] = variant["color_hexes"]
            item["catalog_id"] = row["catalog_id"]
            by_id[row["list_id"]]["items"].append(item)
    for entry in lists:
        entry["items"].sort(
            key=lambda item: (
                item["product"] or "",
                item["color_name"] or "",
                item["catalog_id"],
            )
        )
    return lists


def create_list(conn, payload):
    name = payload.get("name") if isinstance(payload, dict) else None
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
        raise ValueError("Angiv et listenavn på 1–100 tegn.")
    conn.execute("INSERT INTO catalog_lists (name) VALUES (?)", (name.strip(),))


def change_list(conn, list_id, catalog_id, payload, method):
    if not conn.execute(
        "SELECT id FROM catalog_lists WHERE id=?", (list_id,)
    ).fetchone():
        return False
    if method == "DELETE":
        if catalog_id is None:
            conn.execute("DELETE FROM catalog_list_items WHERE list_id=?", (list_id,))
            conn.execute("DELETE FROM catalog_lists WHERE id=?", (list_id,))
        else:
            conn.execute(
                "DELETE FROM catalog_list_items WHERE list_id=? AND catalog_id=?",
                (list_id, catalog_id),
            )
        return True
    identity = payload.get("catalog_id") if isinstance(payload, dict) else None
    if not isinstance(identity, str) or not 1 <= len(identity) <= 32:
        raise ValueError("Katalogemnet findes ikke.")
    variant = next(
        (row for row in catalog_groups(conn) if identity in row["aliases"]), None
    )
    if variant is None:
        raise ValueError("Katalogemnet findes ikke.")
    linked = {
        row["catalog_id"]
        for row in conn.execute(
            "SELECT catalog_id FROM catalog_list_items WHERE list_id=?", (list_id,)
        )
    }
    if linked.isdisjoint(variant["aliases"]):
        conn.execute(
            "INSERT INTO catalog_list_items (list_id, catalog_id) VALUES (?,?)",
            (list_id, variant["id"]),
        )
    return True


def list_csv(items):
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(CSV_FIELDS)
    for item in items:
        writer.writerow(
            "'" + value
            if isinstance(value, str)
            and (
                value.startswith(("\t", "\r", "\n"))
                or value.lstrip().startswith(("=", "+", "-", "@"))
            )
            else value
            for value in (item[key] for key in CSV_FIELDS)
        )
    return ("\ufeff" + output.getvalue()).encode()
