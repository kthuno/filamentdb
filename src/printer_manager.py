"""Database-backed selection of one read-only printer connection."""

import threading
from contextlib import closing, contextmanager

from .database import connect, transaction
from .printer_profiles import MODELS, active_settings, import_legacy
from .printer_service import PrinterService


class PrinterManager:
    def __init__(self, service_factory=PrinterService):
        self._factory = service_factory
        self._lock = threading.RLock()
        self._service = service_factory(environ={})
        self._identity = None
        self._profile = None

    def start(self):
        with transaction() as conn:
            conn.execute("BEGIN IMMEDIATE")
            import_legacy(conn)
        self.reconfigure()

    def reconfigure(self):
        # Read latest committed selection under the same lock as replacement.
        # An older HTTP request can never restore an older committed selection.
        with self._lock:
            with closing(connect()) as conn:
                profile, settings = active_settings(conn)
            identity = (profile["id"], profile["revision"]) if profile else None
            if identity == self._identity:
                return
            self._service.stop()
            self._service = self._factory(environ={}, settings=settings)
            self._identity = identity
            self._profile = profile
            self._service.start()

    def stop(self):
        with self._lock:
            self._service.stop()

    def api_snapshot(self):
        with self._lock:
            result = self._service.api_snapshot()
            if self._profile:
                model = next(
                    m["name"] for m in MODELS if m["id"] == self._profile["model"]
                )
                for printer in result["printers"]:
                    printer["profile_id"] = self._profile["id"]
                    printer["name"] = self._profile["name"]
                    printer["configured_model"] = (
                        model if model == "Bambu Lab" else "Bambu Lab " + model
                    )
            return result

    @contextmanager
    def locked_snapshot(self):
        with self._lock, self._service.locked_snapshot() as snapshot:
            snapshot["profile_context"] = (
                list(self._identity) if self._identity else None
            )
            yield snapshot
