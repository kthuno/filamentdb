"""Optional backend-only printer settings, without deployment details in errors."""

import os
from dataclasses import dataclass, field
from pathlib import Path


class PrinterConfigurationError(ValueError):
    """A configuration failure safe to classify without rendering its input."""


@dataclass(frozen=True, repr=False)
class PrinterSettings:
    host: str
    serial: str
    access_code: str = field(repr=False)
    ca_file: str
    port: int = 8883


def printer_settings(environ=None):
    """Return None when disabled; never read secrets or import Paho in that case."""
    env = os.environ if environ is None else environ
    enabled = env.get("BAMBU_ENABLED", "false").strip().lower()
    if enabled in {"false", "0", "no", ""}:
        return None
    if enabled not in {"true", "1", "yes"}:
        raise PrinterConfigurationError("invalid_enabled")
    try:
        host = env.get("BAMBU_HOST", "").strip()
        serial = env.get("BAMBU_SERIAL", "").strip()
        ca_file = env.get("BAMBU_CA_FILE", "").strip()
        code = env.get("BAMBU_ACCESS_CODE", "")
        code_file = env.get("BAMBU_ACCESS_CODE_FILE", "")
        if bool(code) == bool(code_file):
            raise ValueError
        if code_file:
            with Path(code_file).open("rb") as source:
                raw = source.read(1025)
            if len(raw) > 1024:
                raise ValueError
            code = raw.decode("ascii").rstrip("\r\n")
        port = int(env.get("BAMBU_PORT", "8883"))
        if (
            not host
            or len(host) > 253
            or any(c.isspace() or ord(c) < 33 for c in host)
            or any(c in host for c in "/@?#")
            or not serial
            or len(serial) > 128
            or not serial.isascii()
            or not serial.isalnum()
            or not ca_file
            or not Path(ca_file).is_file()
            or not 1 <= port <= 65535
            or not 1 <= len(code) <= 1024
            or any(ord(c) < 33 or ord(c) > 126 for c in code)
        ):
            raise ValueError
    except (OSError, ValueError, TypeError):
        raise PrinterConfigurationError("invalid_configuration") from None
    return PrinterSettings(host, serial, code, ca_file, port)
