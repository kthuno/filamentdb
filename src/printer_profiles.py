"""Saved Bambu printer profiles. The HTTP layer owns write transactions."""

import ipaddress
import logging
import re
import ssl
import uuid
from dataclasses import dataclass
from pathlib import Path

from .printer_config import PrinterConfigurationError, printer_settings

MODELS = [
    {"id": key, "name": name, "family": family}
    for key, name, family in (
        ("bambu", "Bambu Lab", "enclosed"),
        ("a1-mini", "A1 mini", "mini"),
        ("a1", "A1", "open"),
        ("p1p", "P1P", "frame"),
        ("p1s", "P1S", "enclosed"),
        ("p2s", "P2S", "enclosed"),
        ("x1", "X1", "enclosed"),
        ("x1c", "X1 Carbon", "enclosed"),
        ("x1e", "X1E", "enclosed"),
        ("x2d", "X2D", "dual"),
        ("h2s", "H2S", "wide"),
        ("h2d", "H2D", "dual"),
        ("h2d-pro", "H2D Pro", "dual"),
        ("h2c", "H2C", "dual"),
    )
]
INVALID = "Kontrollér printerens navn, model og forbindelsesoplysninger."
REQUIRED = "Angiv IP-adresse, serienummer, LAN Access code og et betroet CA-certifikat før aktivering."
CONFLICT = "Printeren er ændret. Genindlæs printerlisten og prøv igen."
CERTIFICATE = "Vælg et gyldigt CA-certifikat i PEM-format uden private nøgler."


class ProfileConflict(ValueError):
    """The editor's opening revision is no longer current."""


@dataclass(frozen=True, repr=False)
class SavedSettings:
    host: str
    serial: str
    access_code: str
    ca_pem: str
    port: int = 8883


def initialize(conn, mysql=False):
    suffix = (
        " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin"
        if mysql
        else ""
    )
    conn.execute(
        """CREATE TABLE IF NOT EXISTS printer_profiles (
        id VARCHAR(32) PRIMARY KEY, revision VARCHAR(32) NOT NULL,
        name VARCHAR(100) NOT NULL, model VARCHAR(32) NOT NULL,
        host VARCHAR(253) NOT NULL, serial VARCHAR(128) NOT NULL,
        access_code TEXT NOT NULL, ca_pem TEXT NOT NULL,
        port INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 0)"""
        + suffix
    )

    conn.execute(
        "CREATE TABLE IF NOT EXISTS printer_profile_migration (id INTEGER PRIMARY KEY)"
        + suffix
    )


def import_legacy(conn, environ=None):
    """Import once; later restarts and profile deletion never resurrect env values."""
    if conn.execute("SELECT id FROM printer_profile_migration WHERE id=1").fetchone():
        return
    if not conn.execute("SELECT id FROM printer_profiles LIMIT 1").fetchone():
        try:
            settings = printer_settings(environ)
            if settings:
                with Path(settings.ca_file).open("rb") as source:
                    raw = source.read(32769)
                if len(raw) > 32768:
                    raise ValueError
                save(
                    conn,
                    None,
                    {
                        "name": "Bambu Lab",
                        "model": "bambu",
                        "host": settings.host,
                        "serial": settings.serial,
                        "access_code": settings.access_code,
                        "ca_pem": raw.decode("ascii"),
                        "port": settings.port,
                        "enabled": True,
                    },
                    "POST",
                )
        except (PrinterConfigurationError, OSError, ValueError):
            # Keep the migration retryable, while new UI profiles take precedence.
            logging.getLogger("src.printer_service").warning(
                "printer_legacy_import_error"
            )
            return
    conn.execute("INSERT INTO printer_profile_migration (id) VALUES (1)")


def profiles(conn):
    # Never select the access code or certificate for a browser response.
    return [
        dict(row)
        | {
            "enabled": bool(row["enabled"]),
            "has_access_code": bool(row["has_access_code"]),
            "has_certificate": bool(row["has_certificate"]),
        }
        for row in conn.execute(
            "SELECT id,revision,name,model,host,serial,port,enabled, CASE WHEN access_code<>'' THEN 1 ELSE 0 END AS has_access_code, CASE WHEN ca_pem<>'' THEN 1 ELSE 0 END AS has_certificate FROM printer_profiles ORDER BY name,id"
        )
    ]


def _text(payload, key, maximum):
    value = payload.get(key, "")
    if (
        not isinstance(value, str)
        or len(value) > maximum
        or any(ord(c) < 32 or ord(c) == 127 for c in value)
    ):
        raise ValueError(INVALID)
    return value.strip()


def _host(value):
    if not value:
        return
    try:
        ipaddress.ip_address(value)
        return
    except ValueError:
        pass
    if not re.fullmatch(
        r"(?=.{1,253}\.?$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.?",
        value,
    ):
        raise ValueError(INVALID)


def save(conn, identity, payload, method):
    if not isinstance(payload, dict):
        raise TypeError(INVALID)
    old = (
        conn.execute(
            "SELECT * FROM printer_profiles WHERE id=?", (identity,)
        ).fetchone()
        if identity
        else None
    )
    if method != "POST" and (old is None or payload.get("revision") != old["revision"]):
        raise ProfileConflict(CONFLICT)
    if method == "DELETE":
        conn.execute("DELETE FROM printer_profiles WHERE id=?", (identity,))
        return
    name = _text(payload, "name", 100)
    model = _text(payload, "model", 32)
    host = _text(payload, "host", 253)
    serial = _text(payload, "serial", 128)
    code = _text(payload, "access_code", 1024)
    if not code and old:
        code = old["access_code"]
    pem = payload.get("ca_pem", "")
    if not isinstance(pem, str) or len(pem) > 32768:
        raise ValueError(CERTIFICATE)
    if not pem and old:
        pem = old["ca_pem"]
    if pem:
        try:
            if "PRIVATE KEY" in pem or not pem.strip().startswith(
                "-----BEGIN CERTIFICATE-----"
            ):
                raise ValueError
            ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_verify_locations(cadata=pem)
        except (ssl.SSLError, ValueError):
            raise ValueError(CERTIFICATE) from None
    port = payload.get("port", 8883)
    enabled = payload.get("enabled", False)
    _host(host)
    if (
        not name
        or model not in {m["id"] for m in MODELS}
        or type(enabled) is not bool
        or type(port) is not int
        or not 1 <= port <= 65535
        or (serial and (not serial.isascii() or not serial.isalnum()))
        or any(ord(c) < 33 or ord(c) > 126 for c in code)
    ):
        raise ValueError(INVALID)
    if enabled and not all((host, serial, code, pem)):
        raise ValueError(REQUIRED)
    if enabled:
        conn.execute(
            "UPDATE printer_profiles SET enabled=0,revision=? WHERE enabled=1 AND id<>?",
            (uuid.uuid4().hex, identity or ""),
        )
    values = (
        uuid.uuid4().hex,
        name,
        model,
        host,
        serial,
        code,
        pem,
        port,
        int(enabled),
    )
    if old:
        conn.execute(
            "UPDATE printer_profiles SET revision=?,name=?,model=?,host=?,serial=?,access_code=?,ca_pem=?,port=?,enabled=? WHERE id=?",
            values + (identity,),
        )
    else:
        conn.execute(
            "INSERT INTO printer_profiles (revision,name,model,host,serial,access_code,ca_pem,port,enabled,id) VALUES (?,?,?,?,?,?,?,?,?,?)",
            values + (uuid.uuid4().hex,),
        )


def active_settings(conn):
    row = conn.execute("SELECT * FROM printer_profiles WHERE enabled=1").fetchone()
    if row is None:
        return None, None
    settings = SavedSettings(
        row["host"], row["serial"], row["access_code"], row["ca_pem"], row["port"]
    )
    return dict(row), settings
