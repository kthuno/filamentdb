"""Version-isolated Paho transport. No inventory, HTTP, or telemetry ownership.

Paho 2.2.0 reconnect() calls on_socket_open after TLS and before _send_connect.
_packet_read() decodes remaining_length before its next _sock_recv() call.
The latter private boundary permits rejecting a large frame before body buffering.
Do not upgrade Paho without running the wire-level transport regression tests.
"""

import ssl
from importlib.metadata import version
from uuid import uuid4

import paho.mqtt.client as mqtt

from .printer_config import PrinterConfigurationError

PAHO_VERSION = "2.2.0"
MAX_PACKET = 256 * 1024


class PrinterIdentityError(ssl.SSLCertVerificationError):
    """Authenticated certificate does not identify the configured printer."""


class PacketTooLarge(OSError):
    """MQTT remaining length exceeds the application's bounded packet limit."""


def tls_context(ca_file=None, *, ca_pem=None):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False  # Replaced by mandatory exact CN validation.
    context.verify_mode = ssl.CERT_REQUIRED
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    try:
        if ca_pem is not None:
            context.load_verify_locations(cadata=ca_pem)
        else:
            context.load_verify_locations(cafile=ca_file)
    except (OSError, ssl.SSLError):
        raise PrinterConfigurationError("invalid_ca_bundle") from None
    return context


class BambuTransport(mqtt.Client):
    """One fixed report subscription and pushall; no generic command interface."""

    def __init__(self, settings, on_event, on_report=None):
        super().__init__(
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
            client_id="filamentdb-" + uuid4().hex[:12],
            clean_session=True,
            protocol=mqtt.MQTTv311,
            reconnect_on_failure=False,
        )
        if version("paho-mqtt") != PAHO_VERSION:
            raise RuntimeError("unsupported_mqtt_dependency")
        self._settings = settings
        self._event = on_event
        self._subscription = None
        self._report = f"device/{settings.serial}/report"
        self._request = f"device/{settings.serial}/request"
        self.tls_set_context(
            tls_context(ca_pem=settings.ca_pem)
            if hasattr(settings, "ca_pem")
            else tls_context(settings.ca_file)
        )
        self.username_pw_set("bblp", settings.access_code)
        self.connect_timeout = 5
        self.max_queued_messages_set(1)
        self.on_socket_open = self._verify_identity
        self.on_connect = self._connected
        self.on_subscribe = self._subscribed
        self.on_disconnect = self._disconnected
        self._on_report = on_report
        self.on_message = self._message

    def _message(self, client, userdata, message):
        if message.topic == self._report and self._on_report is not None:
            self._on_report(message.payload)

    def _ssl_wrap_socket(self, tcp_sock):
        # Paho's stock handshake path does not close the wrapped socket when
        # do_handshake raises. Own that resource until the handshake succeeds.
        wrapped = None
        try:
            wrapped = self._ssl_context.wrap_socket(
                tcp_sock,
                server_hostname=self._settings.host,
                do_handshake_on_connect=False,
            )
            wrapped.settimeout(self.connect_timeout)
            wrapped.do_handshake()
            return wrapped
        except BaseException:
            if wrapped is not None:
                wrapped.close()
            tcp_sock.close()
            raise

    def _verify_identity(self, client, userdata, sock):
        try:
            names = [
                value
                for rdn in sock.getpeercert().get("subject", ())
                for key, value in rdn
                if key == "commonName"
            ]
            if (
                not isinstance(sock, ssl.SSLSocket)
                or sock.context.verify_mode != ssl.CERT_REQUIRED
                or names != [self._settings.serial]
            ):
                raise PrinterIdentityError("printer_identity_rejected")
        except (ssl.SSLError, OSError, ValueError, TypeError, AttributeError):
            sock.close()
            raise PrinterIdentityError("printer_identity_rejected") from None

    def _call_socket_open(self, sock):
        # Enforce the security gate independently of mutable public callbacks and
        # suppress_exceptions. Paho's callback error logging is deliberately bypassed.
        self._verify_identity(self, None, sock)

    def _sock_recv(self, bufsize):
        if self._in_packet["remaining_length"] > MAX_PACKET:
            self._event("packet_rejected")
            raise PacketTooLarge("mqtt_packet_rejected")
        return super()._sock_recv(min(bufsize, MAX_PACKET))

    def _connected(self, client, userdata, flags, reason, properties):
        if reason.is_failure:
            self._event(
                "authentication_error"
                if reason.value in {134, 135}
                else "protocol_error"
            )
            self.disconnect()
            return
        self._subscription = self.subscribe(self._report, qos=0)[1]
        self._event("subscribing")

    def _subscribed(self, client, userdata, mid, reasons, properties):
        if mid != self._subscription:
            return
        if not reasons or any(reason.is_failure for reason in reasons):
            self._event("subscription_error")
            self.disconnect()
            return
        self.publish(
            self._request,
            '{"pushing":{"sequence_id":"1","command":"pushall"}}',
            qos=0,
            retain=False,
        )
        self._event("connected")

    def _disconnected(self, *args):
        self._event("disconnected")

    def open(self):
        return self.connect(self._settings.host, self._settings.port, keepalive=30)

    def close(self):
        # Close even if CONNECT never completed or a callback raised.
        try:
            self.disconnect()
        finally:
            self._reset_sockets()
