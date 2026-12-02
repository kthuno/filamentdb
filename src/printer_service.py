"""Optional, bounded printer connection lifecycle; allowlisted in-memory telemetry."""

import logging
import random
import ssl
import threading
import time
from contextlib import contextmanager

from .printer_config import PrinterConfigurationError, printer_settings
from .printer_state import PrinterState

LOG = logging.getLogger(__name__)
PERMANENT = {
    "configuration_error",
    "certificate_error",
    "authentication_error",
    "dependency_error",
    "subscription_error",
    "protocol_error",
}


class PrinterService:
    def __init__(self, environ=None, transport_factory=None, *, settings=None):
        self._settings = settings
        self._environ = environ
        self._factory = transport_factory
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._status = "disabled"
        self._enabled = False
        self._state = PrinterState()
        self._thread = None
        self._last_log = {}

    def _set(self, status):
        with self._lock:
            if self._status in PERMANENT and status == "disconnected":
                return
            if status == "subscribing" and self._status != "subscribing":
                self._state.new_session()
            self._status = status
        self._log_event(status)

    def _log_event(self, status):
        # Constant codes only, at most once per minute for each event.
        now = time.monotonic()
        if now - self._last_log.get(status, float("-inf")) >= 60:
            LOG.info("printer_%s", status)
            self._last_log[status] = now

    def snapshot(self):
        with self._lock:
            return self._state.snapshot(self._status)

    @contextmanager
    def locked_snapshot(self):
        with self._lock:
            yield self._state.snapshot(self._status)

    def api_snapshot(self):
        with self._lock:
            return {
                "enabled": self._enabled,
                "printers": [self._state.snapshot(self._status)]
                if self._enabled
                else [],
            }

    def _receive(self, payload):
        with self._lock:
            result = self._state.ingest(payload)
        if result == "invalid":
            self._log_event("payload_rejected")

    def start(self):
        if self._thread is not None:
            return
        try:
            settings = self._settings or printer_settings(self._environ)
        except PrinterConfigurationError:
            self._enabled = True
            self._set("configuration_error")
            return
        if settings is None:
            return
        self._enabled = True
        self._thread = threading.Thread(
            target=self._run, args=(settings,), name="printer-service", daemon=True
        )
        self._thread.start()

    def _run(self, settings):
        factory = self._factory
        if factory is None:
            try:
                from .bambu_transport import BambuTransport

                factory = BambuTransport
            except ImportError:
                self._set("dependency_error")
                return
        delay = 2
        while not self._stop.is_set():
            self._set("connecting" if delay == 2 else "reconnecting")
            transport = None
            connected_at = time.monotonic()
            try:
                transport = factory(settings, self._set, self._receive)
                transport.open()
                while not self._stop.is_set():
                    result = transport.loop(timeout=0.25)
                    if self.snapshot()["connection"]["status"] in PERMANENT:
                        break
                    if result != 0:
                        break
                    if (
                        self.snapshot()["connection"]["status"] != "connected"
                        and time.monotonic() - connected_at > 10
                    ):
                        break
                    if time.monotonic() - connected_at > 60:
                        delay = 2
            except ssl.SSLCertVerificationError:
                self._set("certificate_error")
            except ssl.SSLError:
                # Other handshake errors can be temporary; never retry insecurely.
                self._set("disconnected")
            except (OSError, TimeoutError):
                self._set("disconnected")
            except (ValueError, RuntimeError):
                self._set("configuration_error")
            except Exception:  # noqa: BLE001 - sanitize untrusted library failures
                # Fail closed without logging arbitrary third-party exception text.
                self._set("dependency_error")
            finally:
                if transport is not None:
                    try:
                        transport.close()
                    except Exception:  # noqa: BLE001 - cleanup must not mask failure
                        self._log_event("cleanup_error")
            if self.snapshot()["connection"]["status"] in PERMANENT:
                return
            if self._stop.is_set():
                break
            self._set("reconnecting")
            self._stop.wait(random.uniform(delay * 0.8, delay))
            delay = min(delay * 2, 120)
        self._set("stopped")

    def stop(self):
        self._stop.set()
        if self._thread is not None and self._thread.ident is not None:
            self._thread.join(timeout=12)
