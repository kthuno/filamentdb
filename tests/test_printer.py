"""Synthetic loopback TLS/MQTT tests; never connect to a physical printer."""

import contextlib
import datetime
import io
import json
import logging
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from src.bambu_transport import MAX_PACKET, BambuTransport
from src.printer_config import (
    PrinterConfigurationError,
    PrinterSettings,
    printer_settings,
)
from src.printer_service import PrinterService

SERIAL = "SYNTHETIC0001"
SECRET = "synthetic-access-code"


def wait_for(predicate, seconds=3):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("Synthetic test condition timed out")


def frame(sock):
    first = sock.recv(1)
    if not first:
        return None
    length = 0
    multiplier = 1
    while True:
        part = sock.recv(1)[0]
        length += (part & 127) * multiplier
        if not part & 128:
            break
        multiplier *= 128
    data = b""
    while len(data) < length:
        part = sock.recv(length - len(data))
        if not part:
            raise OSError
        data += part
    return first[0], data


def length_bytes(length):
    data = bytearray()
    while True:
        value = length % 128
        length //= 128
        data.append(value | (128 if length else 0))
        if not length:
            return bytes(data)


class Certificates:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Synthetic Test CA")])
        now = datetime.datetime.now(datetime.UTC)
        self.ca = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(self.key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=2))
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), True)
            .add_extension(
                x509.KeyUsage(
                    False, False, False, False, False, True, True, False, False
                ),
                True,
            )
            .sign(self.key, hashes.SHA256())
        )
        self.ca_file = self.directory / "ca.pem"
        self.ca_file.write_bytes(self.ca.public_bytes(serialization.Encoding.PEM))

    def server_context(
        self, names=(SERIAL,), expired=False, wrong_signer=False, server_auth=True
    ):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        subject = x509.Name(
            [x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Synthetic")]
            + [x509.NameAttribute(NameOID.COMMON_NAME, name) for name in names]
        )
        now = datetime.datetime.now(datetime.UTC)
        cert = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(self.ca.subject)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=2))
            .not_valid_after(now + datetime.timedelta(days=-1 if expired else 1))
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), True)
            .add_extension(
                x509.ExtendedKeyUsage(
                    [
                        ExtendedKeyUsageOID.SERVER_AUTH
                        if server_auth
                        else ExtendedKeyUsageOID.CLIENT_AUTH
                    ]
                ),
                False,
            )
            .sign(key if wrong_signer else self.key, hashes.SHA256())
        )
        cert_file = self.directory / "server.pem"
        key_file = self.directory / "server.key"
        cert_file.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
        key_file.write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.TraditionalOpenSSL,
                serialization.NoEncryption(),
            )
        )
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert_file, key_file)
        return context


class Broker:
    def __init__(self, context, *, auth=0, oversized=False, cycles=1, on_ready=None):
        self.listener = socket.socket()
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen()
        self.listener.settimeout(0.1)
        self.port = self.listener.getsockname()[1]
        self.context = context
        self.auth = auth
        self.oversized = oversized
        self.cycles = cycles
        self.on_ready = on_ready
        self.received = []
        self.accepted = 0
        self.ready = threading.Event()
        self.stop_event = threading.Event()
        self.active = None
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def run(self):
        for _ in range(self.cycles):
            raw = None
            try:
                while not self.stop_event.is_set():
                    try:
                        raw, _ = self.listener.accept()
                        break
                    except TimeoutError:
                        continue
                if raw is None:
                    return
                self.accepted += 1
                raw.settimeout(2)
                with raw, self.context.wrap_socket(raw, server_side=True) as tls:
                    self.active = tls
                    packet = frame(tls)
                    if packet is None:
                        continue
                    self.received.append(packet)
                    tls.sendall(bytes([0x20, 2, 0, self.auth]))
                    if self.auth:
                        continue
                    packet = frame(tls)
                    if packet is None:
                        continue
                    self.received.append(packet)
                    mid = packet[1][:2]
                    tls.sendall(b"\x90\x03" + mid + b"\x00")
                    packet = frame(tls)
                    if packet is None:
                        continue
                    self.received.append(packet)
                    self.ready.set()
                    if self.on_ready:
                        self.on_ready(tls)
                    if self.oversized:
                        # Send only the advertised length, never the large body.
                        tls.sendall(b"\x30" + length_bytes(MAX_PACKET + 1))
                    if self.cycles > 1:
                        continue
                    while not self.stop_event.is_set():
                        packet = frame(tls)
                        if packet is None:
                            break
                        self.received.append(packet)
            except (OSError, ssl.SSLError, IndexError):
                pass
            finally:
                self.active = None

    def close(self):
        self.stop_event.set()
        if self.active:
            with contextlib.suppress(OSError):
                self.active.shutdown(socket.SHUT_RDWR)
        self.thread.join(3)
        self.listener.close()
        if self.thread.is_alive():
            raise AssertionError("Synthetic broker leaked thread")


class PrinterTransportTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.certs = Certificates(self.temp.name)

    def broker(self, **kwargs):
        context = kwargs.pop("context", None) or self.certs.server_context()
        broker = Broker(context, **kwargs)
        self.addCleanup(broker.close)
        return broker

    def client(self, broker, ca_file=None):
        events = []
        settings = PrinterSettings(
            "127.0.0.1", SERIAL, SECRET, str(ca_file or self.certs.ca_file), broker.port
        )
        client = BambuTransport(settings, events.append)
        self.addCleanup(client.close)
        return client, events

    def pump(self, client, predicate):
        until = time.monotonic() + 3
        while time.monotonic() < until and not predicate():
            client.loop(timeout=0.01)
        self.assertTrue(predicate())

    def test_wire_connect_subscribe_pushall_and_sensitive_reports_discarded(self):
        sensitive = json.dumps({"liveview": {"password": "synthetic-camera-secret"}})

        def report(tls):
            payload = b"\x00\x01x" + sensitive.encode()
            tls.sendall(b"\x30" + length_bytes(len(payload)) + payload)

        broker = self.broker(on_ready=report)
        client, events = self.client(broker)
        client.open()
        self.pump(client, lambda: broker.ready.is_set())
        client.loop(timeout=0.05)
        self.assertEqual([p[0] >> 4 for p in broker.received[:3]], [1, 8, 3])
        self.assertIn(SECRET.encode(), broker.received[0][1])
        self.assertIn(b"device/SYNTHETIC0001/report", broker.received[1][1])
        self.assertTrue(broker.received[2][1].endswith(b'"command":"pushall"}}'))
        self.assertIn("connected", events)
        self.assertNotIn("synthetic-camera-secret", repr(events))
        self.assertIsInstance(client.socket(), ssl.SSLSocket)

    def test_saved_pem_settings_use_the_same_verified_wire_transport(self):
        from src.printer_profiles import SavedSettings

        broker = self.broker()
        settings = SavedSettings(
            "127.0.0.1", SERIAL, SECRET, self.certs.ca_file.read_text(), broker.port
        )
        events = []
        client = BambuTransport(settings, events.append)
        self.addCleanup(client.close)
        client.open()
        self.pump(client, lambda: broker.ready.is_set())
        self.assertIn("connected", events)
        self.assertIn(SECRET.encode(), broker.received[0][1])

    def test_negative_tls_cases_never_send_connect_and_close_socket(self):
        for case in (
            "untrusted",
            "signature",
            "expired",
            "wrong",
            "missing",
            "multiple",
        ):
            with self.subTest(case=case):
                context = self.certs.server_context(
                    names={
                        "wrong": ("OTHER",),
                        "missing": (),
                        "multiple": (SERIAL, SERIAL),
                    }.get(case, (SERIAL,)),
                    expired=case == "expired",
                    wrong_signer=case == "signature",
                )
                broker = self.broker(context=context)
                if case == "untrusted":
                    other = Path(self.temp.name) / "other"
                    other.mkdir(exist_ok=True)
                    ca = Certificates(other).ca_file
                else:
                    ca = self.certs.ca_file
                client, _ = self.client(broker, ca)
                # Even a caller changing Paho's exception policy or public callback
                # cannot bypass our mandatory socket-open gate.
                client.suppress_exceptions = True
                client.on_socket_open = lambda *args: None
                with self.assertRaises(ssl.SSLCertVerificationError):
                    client.open()
                client.close()
                broker.thread.join(3)
                self.assertEqual(broker.received, [])
                self.assertIsNone(client.socket())

    def test_every_reconnect_revalidates_identity(self):
        good = self.broker()
        client, _ = self.client(good)
        client.open()
        self.pump(client, lambda: good.ready.is_set())
        client.close()
        bad = self.broker(context=self.certs.server_context(names=("OTHER",)))
        client._port = bad.port
        with self.assertRaises(ssl.SSLCertVerificationError):
            client.reconnect()
        client.close()
        bad.thread.join(3)
        self.assertEqual(bad.received, [])

    def test_oversized_frame_rejected_from_header_before_body_read(self):
        broker = self.broker(oversized=True)
        client, events = self.client(broker)
        client.open()
        self.pump(client, lambda: "packet_rejected" in events)
        self.assertEqual(len(client._in_packet["packet"]), 0)
        self.assertGreater(client._in_packet["remaining_length"], MAX_PACKET)

    def test_malformed_remaining_length_is_bounded(self):
        broker = self.broker(
            on_ready=lambda tls: tls.sendall(b"\x30\xff\xff\xff\xff\xff")
        )
        client, _ = self.client(broker)
        client.open()
        self.pump(client, lambda: broker.ready.is_set())
        result = 0
        for _ in range(10):
            result = client.loop(timeout=0.01)
            if result:
                break
        self.assertNotEqual(result, 0)
        self.assertLessEqual(len(client._in_packet["packet"]), MAX_PACKET)

    def test_authentication_rejection_is_permanent_and_logs_are_sanitized(self):
        broker = self.broker(auth=5)
        env = self.env(broker)
        output = io.StringIO()
        handler = logging.StreamHandler(output)
        logger = logging.getLogger("src.printer_service")
        logger.addHandler(handler)
        self.addCleanup(logger.removeHandler, handler)
        with patch.object(logger, "level", logging.INFO):
            service = PrinterService(env)
            service.start()
            self.addCleanup(service.stop)
            wait_for(
                lambda: (
                    service.snapshot()["connection"]["status"] == "authentication_error"
                )
            )
            service._thread.join(2)
        self.assertFalse(service._thread.is_alive())
        self.assertEqual(broker.accepted, 1)
        self.assertNotIn(SECRET, output.getvalue())
        self.assertNotIn(SERIAL, output.getvalue())
        self.assertNotIn("127.0.0.1", output.getvalue())

    def env(self, broker):
        return {
            "BAMBU_ENABLED": "true",
            "BAMBU_HOST": "127.0.0.1",
            "BAMBU_PORT": str(broker.port),
            "BAMBU_SERIAL": SERIAL,
            "BAMBU_ACCESS_CODE": SECRET,
            "BAMBU_CA_FILE": str(self.certs.ca_file),
        }

    def test_power_cycle_reconnect_resubscribe_and_stop(self):
        broker = self.broker(cycles=2)
        service = PrinterService(self.env(broker))
        self.addCleanup(service.stop)
        with patch("src.printer_service.random.uniform", return_value=0.01):
            service.start()
            wait_for(lambda: len(broker.received) >= 6)
            service.stop()
        self.assertEqual([p[0] >> 4 for p in broker.received[:6]], [1, 8, 3, 1, 8, 3])
        self.assertFalse(service._thread.is_alive())

    def test_disabled_invalid_config_secret_file_and_repr(self):
        self.assertIsNone(printer_settings({}))
        env = self.env(self.broker())
        settings = printer_settings(env)
        self.assertNotIn(SECRET, repr(settings))
        secret = Path(self.temp.name) / "secret"
        secret.write_text(SECRET + "\n")
        env.pop("BAMBU_ACCESS_CODE")
        env["BAMBU_ACCESS_CODE_FILE"] = str(secret)
        self.assertEqual(printer_settings(env).access_code, SECRET)
        env["BAMBU_ACCESS_CODE"] = SECRET
        with self.assertRaisesRegex(
            PrinterConfigurationError, "^invalid_configuration$"
        ):
            printer_settings(env)
        service = PrinterService(env)
        service.start()
        self.assertEqual(
            service.snapshot()["connection"]["status"], "configuration_error"
        )
        self.assertIsNone(service._thread)

    def test_transient_failure_retries_without_blocking_startup(self):
        attempts = []

        class Offline:
            def __init__(self, settings, event, on_report=None):
                attempts.append(1)

            def open(self):
                raise TimeoutError("must-not-be-logged")

            def close(self):
                pass

        service = PrinterService(self.env(self.broker()), Offline)
        self.addCleanup(service.stop)
        with patch("src.printer_service.random.uniform", return_value=0.01):
            service.start()
            wait_for(lambda: len(attempts) >= 2)
            service.stop()
        self.assertFalse(service._thread.is_alive())

    def test_dependency_version_fails_closed(self):
        broker = self.broker()
        with (
            patch("src.bambu_transport.version", return_value="unexpected"),
            self.assertRaisesRegex(RuntimeError, "unsupported_mqtt_dependency"),
        ):
            self.client(broker)

    def test_identity_gate_and_connect_use_the_same_socket(self):
        broker = self.broker()
        client, _ = self.client(broker)
        verified = []
        original_verify = client._verify_identity
        original_send = client._send_connect

        def verify(owner, userdata, sock):
            original_verify(owner, userdata, sock)
            verified.append(sock)

        def send(keepalive):
            self.assertEqual(len(verified), 1)
            self.assertIs(verified[0], client.socket())
            return original_send(keepalive)

        with (
            patch.object(client, "_verify_identity", side_effect=verify),
            patch.object(client, "_send_connect", side_effect=send),
        ):
            client.open()
            self.pump(client, lambda: broker.ready.is_set())
        self.assertEqual(broker.accepted, 1)

    def test_certificate_failure_stops_supervisor_and_has_no_connect(self):
        broker = self.broker(context=self.certs.server_context(names=("OTHER",)))
        service = PrinterService(self.env(broker))
        self.addCleanup(service.stop)
        service.start()
        wait_for(
            lambda: service.snapshot()["connection"]["status"] == "certificate_error"
        )
        service._thread.join(2)
        self.assertFalse(service._thread.is_alive())
        self.assertEqual(broker.received, [])

    def test_disabled_start_does_not_create_worker(self):
        service = PrinterService({})
        service.start()
        service.stop()
        self.assertIsNone(service._thread)
        self.assertEqual(service.snapshot()["connection"]["status"], "disabled")

    def test_application_restart_and_sigterm_with_offline_printer(self):
        # Reserve then close a loopback port to simulate a powered-off printer.
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            port = reserve.getsockname()[1]
        env = dict(os.environ)
        for key in list(env):
            if key.startswith(("BAMBU_", "MYSQL_", "DATABASE_")):
                env.pop(key)
        env.update(
            {
                "HOST": "127.0.0.1",
                "PORT": "0",
                "DATABASE_PATH": str(Path(self.temp.name) / "app.sqlite3"),
                "BAMBU_ENABLED": "true",
                "BAMBU_HOST": "127.0.0.1",
                "BAMBU_PORT": str(port),
                "BAMBU_SERIAL": SERIAL,
                "BAMBU_ACCESS_CODE": SECRET,
                "BAMBU_CA_FILE": str(self.certs.ca_file),
            }
        )
        for _ in range(2):
            process = subprocess.Popen(
                [sys.executable, "-u", "-m", "src.app"],
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            try:
                # Wait on a bounded helper to avoid an unbounded pipe readline.
                lines = []
                reader = threading.Thread(
                    target=lambda lines=lines, process=process: lines.append(
                        process.stdout.readline()
                    ),
                    daemon=True,
                )
                reader.start()
                reader.join(5)
                self.assertFalse(reader.is_alive())
                self.assertIn("http://127.0.0.1:", lines[0])
                base_url = lines[0].strip().split(" ", 1)[1]
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                with opener.open(base_url + "/api/filaments", timeout=3) as response:
                    self.assertEqual(json.load(response), [])
                process.terminate()
                stdout, stderr = process.communicate(timeout=15)
                self.assertEqual(
                    process.returncode, 0, "Application did not shut down cleanly"
                )
                self.assertNotIn(SECRET, stdout + stderr)
                self.assertNotIn(SERIAL, stdout + stderr)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.communicate()

    def test_invalid_ca_configuration_does_not_retry(self):
        broker = self.broker()
        invalid = Path(self.temp.name) / "invalid-ca"
        invalid.write_text("synthetic invalid CA data")
        env = self.env(broker)
        env["BAMBU_CA_FILE"] = str(invalid)
        service = PrinterService(env)
        self.addCleanup(service.stop)
        service.start()
        wait_for(
            lambda: service.snapshot()["connection"]["status"] == "configuration_error"
        )
        service._thread.join(2)
        self.assertFalse(service._thread.is_alive())
        self.assertEqual(broker.accepted, 0)

    def test_secure_wire_reports_reach_normalized_service(self):
        def reports(tls):
            topic = b"device/SYNTHETIC0001/report"
            for percent in (64, 67):
                body = json.dumps(
                    {
                        "print": {
                            "gcode_state": "RUNNING",
                            "mc_percent": percent,
                            "tag_uid": "SYNTHETIC-PRIVATE",
                        }
                    }
                ).encode()
                payload = len(topic).to_bytes(2, "big") + topic + body
                tls.sendall(b"\x30" + length_bytes(len(payload)) + payload)

        broker = self.broker(on_ready=reports)
        service = PrinterService(self.env(broker))
        self.addCleanup(service.stop)
        service.start()
        wait_for(lambda: service.snapshot()["job"]["progress_percent"] == 67)
        snapshot = service.api_snapshot()
        self.assertTrue(snapshot["enabled"])
        self.assertFalse(snapshot["printers"][0]["connection"]["stale"])
        self.assertNotIn("SYNTHETIC-PRIVATE", json.dumps(snapshot))
        service.stop()

    def test_client_only_certificate_is_rejected_before_credentials(self):
        broker = self.broker(context=self.certs.server_context(server_auth=False))
        client, _ = self.client(broker)
        with self.assertRaises(ssl.SSLCertVerificationError):
            client.open()
        client.close()
        broker.thread.join(3)
        self.assertEqual(broker.received, [])
        self.assertIsNone(client.socket())
