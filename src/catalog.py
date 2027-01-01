"""Live Piitaya catalog and shared product details for linked spools."""

import json
import re
from collections import defaultdict
from datetime import UTC, datetime
from urllib.request import HTTPRedirectHandler, build_opener

from .prints import validate_project_url

SOURCE = "https://piitaya.github.io/bambu-filaments/filaments.json"
MAX_FEED = 2_000_000


def initialize_catalog(conn, mysql=False):
    conn.execute("""CREATE TABLE IF NOT EXISTS filament_catalog (
        id VARCHAR(32) PRIMARY KEY,
        sku VARCHAR(32) NOT NULL,
        metadata TEXT NOT NULL,
        product_url TEXT NOT NULL,
        active INTEGER NOT NULL,
        fetched_at VARCHAR(32) NOT NULL
    )""")
    columns = conn.execute(
        "SHOW COLUMNS FROM filaments LIKE 'catalog_id'"
        if mysql
        else "PRAGMA table_info(filaments)"
    ).fetchall()
    if not (columns if mysql else any(col["name"] == "catalog_id" for col in columns)):
        conn.execute("ALTER TABLE filaments ADD COLUMN catalog_id VARCHAR(32) NULL")


class FixedCatalogSource(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_catalog():
    try:
        with build_opener(FixedCatalogSource).open(SOURCE, timeout=8) as response:
            content = response.read(MAX_FEED + 1)
        if len(content) > MAX_FEED:
            raise ValueError("Catalog exceeds size limit")
        return parse_catalog(json.loads(content))
    except (OSError, ValueError, TypeError) as error:
        raise ValueError("Kataloget kunne ikke hentes. Prøv igen senere.") from error


def parse_catalog(rows):
    if not isinstance(rows, list) or not rows:
        raise ValueError("Invalid catalog")
    variants = {}
    for row in rows:
        if not isinstance(row, dict):
            raise TypeError("Invalid variant")
        identity = row.get("id")
        sku = row.get("sku")
        if (
            not isinstance(identity, str)
            or not re.fullmatch(r"[A-Z0-9-]{1,32}", identity)
            or identity in variants
            or (
                sku not in (None, "")
                and (not isinstance(sku, str) or not re.fullmatch(r"[0-9]{5}", sku))
            )
        ):
            raise ValueError("Invalid catalog identifier")
        metadata = {}
        for field in ("material", "product", "color_name"):
            value = row.get(field)
            if value is not None and (not isinstance(value, str) or len(value) > 200):
                raise ValueError("Invalid catalog text")
            metadata[field] = value
        colors = row.get("color_hexes")
        if (
            not isinstance(colors, list)
            or not colors
            or len(colors) > 16
            or any(
                not isinstance(color, str) or not re.fullmatch(r"[A-Fa-f0-9]{8}", color)
                for color in colors
            )
        ):
            raise ValueError("Invalid catalog colors")
        metadata["color_hexes"] = colors
        for field in ("weight", "temp_min", "temp_max"):
            value = row.get(field)
            if value is not None and (
                type(value) is not int or not 0 < value <= 100_000
            ):
                raise ValueError("Invalid catalog measurement")
            metadata[field] = value
        variants[identity] = (sku or "", json.dumps(metadata, ensure_ascii=False))
    return variants


def catalog_spool_fields(metadata):
    material = metadata["material"] or metadata["product"] or "Unknown"
    product = metadata["product"] or ""
    prefix = material + " "
    subtype = (
        product[len(prefix) :]
        if product.startswith(prefix)
        else ("" if product == material else product)
    )
    color = metadata["color_hexes"][0].upper()
    return {
        "manufacturer": "Bambu Lab",
        "material": material,
        "material_subtype": subtype[:100],
        "color": metadata["color_name"] or "",
        "color_hex": "#" + color[:6],
        "transparency": "opaque" if color[6:] == "FF" else "transparent",
    }


def sync_catalog_spools(conn):
    """Keep the spool fields used by inventory queries in sync with catalog metadata."""
    rows = conn.execute("""SELECT f.*,c.metadata AS catalog_metadata
        FROM filaments f JOIN filament_catalog c ON c.id=f.catalog_id""").fetchall()
    for row in rows:
        fields = catalog_spool_fields(json.loads(row["catalog_metadata"]))
        if any(row[key] != value for key, value in fields.items()):
            # Field names are fixed by catalog_spool_fields.
            assignments = ", ".join(key + "=?" for key in fields)
            conn.execute(
                f"UPDATE filaments SET {assignments} WHERE id=?",
                [*fields.values(), row["id"]],
            )


def replace_catalog(conn, variants):
    stamp = datetime.now(UTC).isoformat(timespec="seconds")
    known = {row["id"] for row in conn.execute("SELECT id FROM filament_catalog")}
    conn.execute("UPDATE filament_catalog SET active=0 WHERE active=1")
    conn.executemany(
        "UPDATE filament_catalog SET sku=?, metadata=?, active=1, fetched_at=? WHERE id=?",
        [
            (sku, metadata, stamp, key)
            for key, (sku, metadata) in variants.items()
            if key in known
        ],
    )
    conn.executemany(
        """INSERT INTO filament_catalog (sku,metadata,active,fetched_at,id,product_url)
        VALUES (?,?,1,?,?,'')""",
        [
            (sku, metadata, stamp, key)
            for key, (sku, metadata) in variants.items()
            if key not in known
        ],
    )

    sync_catalog_spools(conn)


def catalog_groups(conn):
    groups = defaultdict(list)
    for row in conn.execute("SELECT * FROM filament_catalog ORDER BY active DESC, id"):
        variant = dict(row)
        variant.update(json.loads(variant.pop("metadata")))
        key = (
            (
                variant["sku"],
                variant["material"],
                variant["product"],
                tuple(color.upper() for color in variant["color_hexes"]),
                variant["weight"],
            )
            if variant["sku"]
            else (variant["id"],)
        )
        groups[key].append(variant)
    for variants in groups.values():
        card = variants[0].copy()
        card["spool_fields"] = catalog_spool_fields(card)
        urls = {
            variant["product_url"] for variant in variants if variant["product_url"]
        }
        card.update(
            aliases=[variant["id"] for variant in variants],
            active_aliases=[variant["id"] for variant in variants if variant["active"]],
            product_url=next(iter(urls)) if len(urls) == 1 else "",
            link_conflict=len(urls) > 1,
            spools=[],
        )
        yield card


def spool_rows(conn):
    by_alias = {
        identity: group
        for group in catalog_groups(conn)
        for identity in group["aliases"]
    }
    for (
        record
    ) in conn.execute("""SELECT f.*, c.sku AS shared_sku, c.product_url AS shared_url
        FROM filaments f LEFT JOIN filament_catalog c ON c.id=f.catalog_id ORDER BY f.id DESC"""):
        row = dict(record)
        sku = row.pop("shared_sku")
        url = row.pop("shared_url")
        group = by_alias.get(row["catalog_id"])
        if group and not group["link_conflict"]:
            url = group["product_url"]
        yield row, sku, url, group


def shared_product(row, sku, url):
    if sku is not None:
        row.update(product_id=sku, product_url=url)
    return row


def catalog_overview(conn):
    variants = sorted(catalog_groups(conn), key=lambda row: row["id"])
    by_id = {
        identity: variant for variant in variants for identity in variant["aliases"]
    }
    by_sku = defaultdict(list)
    for variant in variants:
        if variant["active"] and variant["sku"]:
            by_sku[variant["sku"]].append(variant["id"])
    unmatched = []
    for row in conn.execute("""SELECT id,name,manufacturer,product_id,product_url,catalog_id,archived,label_token,remaining
        FROM filaments ORDER BY id DESC"""):
        spool = dict(row)
        if spool["catalog_id"] in by_id:
            by_id[spool["catalog_id"]]["spools"].append(spool)
        elif spool["manufacturer"].strip().casefold() in {
            "bambu lab",
            "bambulab",
            "bambu",
        }:
            identity = spool["product_id"].strip()
            spool["candidates"] = (
                [identity]
                if identity in by_id and identity in by_id[identity]["active_aliases"]
                else by_sku.get(identity, [])
            )
            unmatched.append(spool)
    return {
        "variants": variants,
        "unmatched": unmatched,
        "fetched_at": max(
            (variant["fetched_at"] for variant in variants), default=None
        ),
    }


def save_link(conn, payload):
    if not isinstance(payload, dict) or set(payload) != {"id", "product_url"}:
        raise ValueError("Ugyldigt katalogprodukt.")
    identity, url = payload["id"], payload["product_url"]
    if not isinstance(identity, str) or not isinstance(url, str) or len(url) > 5000:
        raise ValueError("Ugyldigt katalogprodukt.")
    url = validate_project_url(url)
    group = next(
        (row for row in catalog_groups(conn) if identity in row["aliases"]), None
    )
    if group is None:
        raise ValueError("Ugyldigt katalogprodukt.")
    conn.executemany(
        "UPDATE filament_catalog SET product_url=? WHERE id=?",
        [(url, alias) for alias in group["aliases"]],
    )


def attach_spools(conn, payload):
    if not isinstance(payload, list) or not 0 < len(payload) <= 1000:
        raise ValueError("Vælg spoler til kataloget.")
    overview = catalog_overview(conn)
    variants = {
        alias: row for row in overview["variants"] for alias in row["active_aliases"]
    }
    spools = {row["id"]: row for row in overview["unmatched"]}
    grouped = defaultdict(list)
    for link in payload:
        if (
            not isinstance(link, dict)
            or set(link) != {"spool_id", "catalog_id"}
            or type(link["spool_id"]) is not int
            or not isinstance(link["catalog_id"], str)
            or link["catalog_id"] not in variants
        ):
            raise ValueError("Ugyldig katalogtilknytning.")
        spool = spools.pop(link["spool_id"], None)
        if spool is None:
            raise ValueError("Spolen er ændret. Genindlæs kataloget.")
        grouped[variants[link["catalog_id"]]["id"]].append((link["catalog_id"], spool))
    for identity, rows in grouped.items():
        variant = variants[identity]
        urls = {row["product_url"] for _, row in rows if row["product_url"]}
        if variant["product_url"]:
            urls.add(variant["product_url"])
        if len(urls) > 1 or variant["link_conflict"]:
            raise ValueError(
                "Spolerne har forskellige produktlinks. Afklar dem før tilknytning."
            )
        if urls and not variant["product_url"]:
            save_link(conn, {"id": identity, "product_url": urls.pop()})
        conn.executemany(
            "UPDATE filaments SET catalog_id=?, product_id='', product_url='' WHERE id=?",
            [(alias, row["id"]) for alias, row in rows],
        )
    sync_catalog_spools(conn)
