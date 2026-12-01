# Optional Bambu Lab printer connectivity

[Back to README](../README.md)

Phases 1 and 2 provide secure backend MQTT connectivity, allowlisted telemetry
normalization and the read-only `/api/printers/status` endpoint. The standalone Printer page and compact Dashboard status card display these
values. Printer appears directly below Dashboard in the primary navigation.
No database changes, inventory deductions, printer controls, camera access,
additional containers, or new network listeners are introduced.
The integration is disabled by default; unrelated app health is independent of
printer availability. Anyone with access to the application can view normalized printer status,
including current print names.
The existing application access boundary is unchanged; there is no new login.

## Requirements and configuration

The backend/container must reach the configured printer on outbound TCP 8883.
No inbound internet port forwarding, privileged container, host networking,
Docker socket access, database grants, or nginx changes are needed.
Actual Docker-to-printer routing has not been physically verified. The owner
must check connectivity from the deployment environment before proceeding.
Only the supplied proof of concept verifies X2D, AMS 2 Pro and AMS HT; other
models and firmware remain untested. LAN Only Mode is not required by that
proof of concept. Do not change printer operating modes automatically.

Install the optional dependency for direct Python operation:

```sh
python3 -m pip install -r requirements-printer.txt
```

The production image includes the pinned dependency but no credentials or CA
bundle. Configuration uses exported environment variables for direct Python
startup; the app does not load dotenv files. Compose uses its selected env file.
Use placeholders in public examples; keep actual values exclusively in ignored
local runtime files. Do not paste credentials, serials or raw reports into issues.

| Variable | Meaning |
|---|---|
| `BAMBU_ENABLED` | `false` by default; enable with `true` |
| `BAMBU_HOST` | Backend-reachable printer address, without URL credentials |
| `BAMBU_PORT` | MQTT TLS port, default 8883 |
| `BAMBU_SERIAL` | Exact certificate identity, from the printer's device information |
| `BAMBU_ACCESS_CODE` | LAN Access Code from printer network settings |
| `BAMBU_ACCESS_CODE_FILE` | Alternative backend-readable ASCII secret file |
| `BAMBU_CA_FILE` | Backend/container path to the independently trusted CA bundle |
| `BAMBU_RUNTIME_DIRECTORY` | Compose-only source directory, default `./local/printer` |

Supply exactly one credential source. Secret files are limited to 1024 bytes;
a trailing newline is accepted. Credentials are not persisted to the database.
An access code can permit more than status access on the printer; protect it
accordingly. Environment credentials can be visible to Docker administrators
through container inspection. Secret files avoid placing the code in container
environment values. Protect the env file with mode 600.

## CA installation and maintenance

The manufacturer bundle is deliberately not redistributed in the repository or
image. Official source: Bambu Studio's
[`resources/cert/printer.cer`](https://github.com/bambulab/BambuStudio/blob/f75448910c279287556ff8347606c87138c22347/resources/cert/printer.cer).
Pinned upstream commit: `f75448910c279287556ff8347606c87138c22347`.
Expected SHA-256:
`36f2bcee347ec7adce719b5fd350099591a4d3d0ec4e039c7019890d78e152a0`.
The file contains five PEM certificates despite its `.cer` extension.
There is no established certificate-specific redistribution permission in this
review; Bambu Studio's repository license is not treated as sufficient evidence
for separately redistributing this bundle.

Download from the pinned official HTTPS URL independently of any printer
connection. Never establish trust by fetching certificates from an unverified
printer. Run these commands on the Docker daemon host (or in the corresponding
host directory when using a remote Docker context):

```sh
mkdir -p local/printer
curl --fail --location --proto '=https' --tlsv1.2 \
  https://raw.githubusercontent.com/bambulab/BambuStudio/f75448910c279287556ff8347606c87138c22347/resources/cert/printer.cer \
  -o local/printer/ca.candidate
python3 - <<'PYTHON'
import hashlib
from pathlib import Path
candidate = Path('local/printer/ca.candidate')
expected = '36f2bcee347ec7adce719b5fd350099591a4d3d0ec4e039c7019890d78e152a0'
if hashlib.sha256(candidate.read_bytes()).hexdigest() != expected:
    raise SystemExit('CA checksum mismatch; do not install')
candidate.replace('local/printer/ca.pem')
PYTHON
chmod 644 local/printer/ca.pem
```

The host directory must be traversable and CA readable by container UID 10001.
If using a secret file, create it using a trusted local editor without putting
the code in shell history. On Linux, restrict directory/file ownership to UID
10001, use directory mode 700 and secret-file mode 400. Host administrators
retain administrative access. Adapt equivalent ACLs for other hosts and verify
readability as the actual container user; do not make secrets world-readable.
The entire runtime directory is mounted read-only and excluded from Git and
Docker build contexts. Keep only the required runtime files there.

For controlled updates, review a new official upstream commit, certificate
subjects/validity and checksum independently. Save the previous trusted bundle
outside the mounted directory, verify the candidate checksum, replace `ca.pem`
atomically and restart/recreate the app. A new app release is not required.
Never update trust automatically at startup. Rollback consists of restoring the
previous verified bundle and restarting; an expired or revoked trust anchor
must not be restored merely to bypass a validation failure. No OS trust store
changes or partial-chain trust are used.

## Docker setup and owner validation

Add the variables to your existing private deployment env file; preserve its
existing database and other settings. For secret-file authentication set
`BAMBU_ACCESS_CODE_FILE=/run/filament-printer/access-code` and leave
`BAMBU_ACCESS_CODE` empty. The default container CA path is
`/run/filament-printer/ca.pem`. Enable explicitly with `BAMBU_ENABLED=true`.

Combine the opt-in override with the environment's existing Compose files.
For a MySQL deployment, the owner can review and deliberately run:

```sh
docker compose --env-file .env.mysql -f compose.yaml -f compose.mysql.yaml -f compose.printer.yaml config --quiet
docker compose --env-file .env.mysql -f compose.yaml -f compose.mysql.yaml -f compose.printer.yaml up --build --detach --wait
```

For SQLite omit `-f compose.mysql.yaml` and select the appropriate env file.
Do not switch an existing MySQL deployment to SQLite.
For ordinary `python3 -m src.deploy --no-push` deployments, set
`COMPOSE_FILE=compose.yaml:compose.mysql.yaml:compose.printer.yaml` in the private
MySQL deployment env file. The deployment script honors this setting for
validation, build/start and optional image lookup. Without the printer override,
recreating the app removes its printer environment and CA/secret mount.
These commands recreate the application; they are manual owner actions, not automated validation.
No volume deletion or VERSION change is needed.

Validate from the actual running container by observing only sanitized events:

```sh
docker logs --since 5m filamentdb
```

Expected progression: `printer_connecting`, `printer_subscribing`,
`printer_connected`. Connected means TLS identity validation, MQTT authentication,
and successful subscription, followed by the fixed `pushall` request; it does
not yet demonstrate usable normalized telemetry or physical print success.
Power the printer off and on manually: automatic reconnection should restore
subscription and request a new snapshot without restarting Filament DB.
Check that inventory remains available throughout. A container healthcheck
intentionally does not probe the printer.

`printer_certificate_error` requires checking the independently trusted CA,
certificate validity, configured identity and backend system clock. Do not
turn off verification. `printer_authentication_error` requires checking the
access code. `printer_configuration_error` requires checking required values,
file paths/readability and mutually exclusive credential sources. These errors
stop retries until the application is restarted with corrected configuration.
`printer_reconnecting` covers timeout, powered-off printer and temporary network
failures. Retry delay grows from about 2 seconds to at most 120 seconds with
jitter. Events are logged at most once per minute per code.
Set `BAMBU_ENABLED=false` and recreate/restart to disable the integration.

## Transport security and dependency maintenance

Paho MQTT 2.2.0 is pinned. Upstream
[source](https://github.com/eclipse-paho/paho.mqtt.python/blob/v2.2.0/src/paho/mqtt/client.py)
and [metadata](https://github.com/eclipse-paho/paho.mqtt.python/blob/v2.2.0/pyproject.toml)
were reviewed. It has no mandatory runtime dependencies and offers
EPL-2.0 OR BSD-3-Clause licensing (Eclipse Distribution License 1.0); installed
package license notices remain in the image. See
[EDL notice](https://github.com/eclipse-paho/paho.mqtt.python/blob/v2.2.0/edl-v10).

`bambu_transport.py` isolates four private Paho boundaries:

- `_call_socket_open`: called after chain-validated TLS and before MQTT CONNECT.
  The override runs the mandatory CN gate directly. This small strengthening of
  the proposed public callback design prevents `suppress_exceptions=True` or
  reassignment of the public callback from permitting credentials to be sent.
- `_sock_recv`: `_packet_read` decodes `remaining_length` before reading the body.
  A frame larger than 256 KiB is rejected before that read and before body
  allocation. The bound includes variable MQTT headers, not only JSON payload.
- `_ssl_wrap_socket`: closes the wrapped TLS socket if the handshake fails;
  the reviewed upstream implementation does not explicitly close on that path.
- `_reset_sockets`: guarantees TLS and socket-pair cleanup even when CONNECT or
  identity checking fails.

No installed-library changes or global monkey patches are used. Upgrading Paho
requires reviewing these boundaries, updating the exact version guard and
running the synthetic wire tests. Paho internals are not used elsewhere.
TLS uses an explicit client context with CERT_REQUIRED and minimum TLS 1.2;
normal hostname checking is replaced by exactly one CN matching the configured
serial on the same socket. No trust bypass or insecure fallback is available.
The service logs only fixed codes, never raw payloads or third-party errors.
Only the configured report topic is accepted. `print` fields are explicitly
allowlisted; liveview, system, unknown fields, RFID and hardware identifiers are
never persisted, logged or included in the status API.

## Automated and manual validation

Install `requirements-printer-test.txt` alongside `requirements-printer.txt` to
run tests. Cryptography generates ephemeral synthetic CAs and server certificates
inside temporary directories; no real identities or manufacturer CA is needed.
Tests use an in-process loopback TLS/MQTT broker, not the physical printer.
Run `python3 -m unittest tests.test_printer -v`, then the repository's full checks.
Security cases include untrusted CA, invalid signature, expiry, wrong/missing/
multiple CN, callback suppression, authentication rejection, malformed and
oversized frames, reconnect validation, and socket cleanup.

Physical deployment validation remains an owner action. No production settings
or actual printer connections were used during implementation. Dashboard visual
checks are also owner-only. The owner performs visual validation of the Printer page.

Connection and TLS handshake timeouts are five seconds each; MQTT setup has a
10-second deadline. Hostname resolution uses the operating system resolver,
whose timing is platform-dependent. Resolution runs in the daemon worker and
cannot block HTTP startup; shutdown joins the worker for at most 12 seconds.
A stalled OS resolver can therefore outlive that join until process exit.

## Status API and telemetry semantics

`GET /api/printers/status` returns HTTP 200 regardless of printer availability.
It uses the existing app access boundary, JSON responses and `Cache-Control:
no-store`; no login or new listener is introduced. It does not open a database
connection, publish commands, or create inventory, print or archive records.
Disabled installations return `{"enabled": false, "printers": []}`. Enabled
installations expose one entry with the application-owned ID `primary`, never
a serial-derived identifier. The schema allows additional printers in future.

Each entry contains:

| Field | Contents |
|---|---|
| `connection` | `status`, ISO UTC `last_updated_at`, boolean `stale` |
| `printer` | `model`, `firmware_version`, normalized `state` |
| `job` | `name`, `progress_percent`, `remaining_minutes`, `current_layer`, `total_layers` |
| `temperatures` | Nozzle/bed `current` and `target`, chamber `current` |
| `ams_units` | Local `id`, `model`, `temperature`, `humidity_level`, `slots` |
| AMS slot | Local `id`, `occupied`, `material`, `description`, `color`, `remaining_percent` |

Unavailable values are null, never synthetic zero. Numeric strings are accepted
for verified numeric fields; booleans, nonfinite/out-of-range values and invalid
field types are rejected. Job name and product strings are bounded and exclude
control characters; clients must still escape all printer-supplied strings.
RGBA color is normalized to six-digit RGB; alpha does not imply a verified
transparent-material classification. Remaining filament is a printer estimate
in percent, never measured inventory grams. Humidity is a reported level, not
relative humidity percentage. Drying values, packed extruder temperatures and
hardware model/firmware extraction are intentionally omitted until their exact
schema and meanings have been verified. Model/firmware fields currently remain
null; AMS IDs do not identify hardware models.

Only observed `RUNNING`, `FINISH` and `IDLE` states map to `printing`, `finished`
and `idle`. Other states map to `unknown`. A progress value of 100 or remaining
time of zero never determines completion. FINISH retains the job until IDLE,
a detected new job, data expiry or a new connection session. No persistent job
identity, consumption or historical registration is inferred from MQTT IDs.
Job identifiers are bounded private comparison hints only. Changed identifiers,
changed names and FINISH-to-RUNNING transitions clear previous job fields.

Missing fields preserve valid data within the same session and freshness window.
Explicit null clears a reading; valid zero is retained. Every displayed scalar
has its own monotonic 30-second lifetime. A temperature-only report cannot refresh
old progress. Expired readings become null. `connection.stale` is true when
not connected, no recognized print report has arrived in the current session,
or no recognized report has arrived for 30 seconds. A fresh report does not mean
every optional field is fresh. Disconnected cached readings may be returned
within their field lifetime, but must be presented as cached using `stale`.
Every re-subscription invalidates prior-session readings and requires new reports.
`last_updated_at` identifies the last processed recognized print report; info,
system, liveview, unknown-only and malformed messages do not refresh it.

Nonempty AMS/unit tray arrays are keyed partial updates. Explicit empty/null
collections clear their contents; omitted units/slots expire after 30 seconds.
An explicit empty `tray_type` marks a slot empty and clears all prior filament
information. Null material means unknown occupancy. An ID-only tray is not
assumed empty because it may be a partial report. Changed material, description
or color clears previous spool details before new fields are applied. No missing
slots are invented; single-slot units are supported without special ID rules.
Cache limits are 16 units, 16 slots per unit, bounded scalar strings and 256 KiB
JSON payloads (also bounded at MQTT framing). There are no raw-report queues or
recursive merges. API responses are detached snapshots protected by the service
lock; clients cannot mutate the cache.

The owner has manually validated Phase 1 connectivity, outage detection,
continued app availability and automatic reconnection from the Docker deployment.
A firewall allowance between the backend and printer networks may be required;
restrict it to backend-to-printer TCP 8883 and established return traffic. Do not
publish deployment-specific network addresses in documentation.
The owner has also validated fresh idle telemetry, temperatures, two AMS units
with four-slot and single-slot layouts, and stale-data expiry/recovery after a
power cycle. Active and completed print telemetry has not yet been physically
validated; those cases remain covered by synthetic tests only.
For owner validation, rebuild
with the existing opt-in Compose files, then inspect `/api/printers/status`
locally. Do not paste the response publicly: it can contain private print names.
Check printing/idle/finished, AMS slot changes and stale/offline states. No raw
MQTT diagnostic capture is provided or needed.

## Printer interface

Open Printer, the second menu item after Dashboard, for current connection and
operating state, print progress, remaining-time estimate, layers, available
current/target temperatures and connected AMS slots. Dashboard shows only a
compact connection/state summary, available progress and a link to Printer.
When integration is disabled the Dashboard card is hidden and Printer explains
that the optional connection is disabled. Other application pages are unchanged.

Polling runs at three-second intervals only while either relevant page is
visible. A hidden tab or another route stops polling. Stale/offline readings
are clearly marked as last known values and lose the live color; fetch errors
replace live state with an unavailable message. Missing readings use a dash,
never a zero placeholder. FINISH appears as completed, not an active print.
AMS units use flexible slot grids, including single-slot units. Unknown slot
occupancy stays unknown. Model, firmware and drying data remain unavailable
where backend protocol semantics have not been verified.

Manual UI validation should cover navigation/deep links, disabled integration,
idle/printing/completed state, printer power-off and reconnection, unavailable
fields, loaded/empty AMS slots, and narrow/mobile layouts in each interface
language. Active/completed prints have not yet been physically validated by the
owner; automated synthetic tests cover those states. No service, schema, port,
secret or configuration changes are required for this interface addition.

## Validation record — 2026-12-01

Phase 4 engineering review covered the current implementation without connecting
to the physical printer or modifying production configuration. All fixtures and
network tests used synthetic identities, temporary storage and loopback brokers.
No database migration, grant, extra service, runtime listener or port change was
introduced. VERSION was not changed and deployment was not run by the agent.

| Automated verification | Result |
|---|---|
| Full Python regression suite | 171 tests passed on Python 3.15 |
| Focused printer/security suite | 32 passed with ResourceWarning treated as an error |
| Frontend regression suite | 197 tests passed |
| JavaScript syntax, Ruff lint/format and diff whitespace | Passed |
| Base SQLite and MySQL + printer Compose configuration | Passed with synthetic environment values |
| Current Docker image build | Passed using the existing build-only host-network DNS workaround |
| Isolated Docker smoke test | Disabled and invalid-config modes, inventory/status APIs, Printer assets and SIGTERM passed |
| Package and CA provenance | Paho 2.2.0 metadata/license notices and pinned upstream CA checksum verified |
| Added/new public source hygiene | No private network/host literals, credentials or certificate material added; runtime ignore rules checked |

Docker smoke tests used read-only containers, network disabled and tmpfs data,
with no host ports or persistent volumes. The image retained Paho's license
notices and contained no local environment/runtime directory. CI smoke checks
also verify the pinned MQTT dependency and disabled status endpoint. The CI
matrix includes Python 3.11/3.13/3.15; this local record does not claim that all
three runtimes or GitHub CI were executed. Disposable live MySQL integration
was not run; there were no schema or database-domain changes.

A small synthetic workload of 20,340 reports (one AMS and one slot) took about
1.47 seconds with tracemalloc enabled and retained about 21 KB, peaking at about
24 KB of traced Python allocations. This checks bounded cache behavior for that
fixture, not production throughput, process RSS or a maximum-size workload.
The cache's unit/slot limits are separately regression-tested. No raw telemetry
was written to disk or database during the workload.

Review fixes reject wrongly typed printer-state fields without refreshing
freshness and reclaim expired slot IDs before admitting new slots. A new
negative TLS test confirms that a client-auth-only certificate cannot establish
server trust or receive MQTT credentials. Existing tests retain coverage for
untrusted/signature-invalid/expired certificates, missing/multiple/wrong CN,
callback suppression, reconnect validation, authentication failures, packet
limits, secret exclusion and shutdown. Logging was reviewed: only fixed event
codes are emitted, with rate limiting; no Paho debug logging is enabled.

| Owner/manual evidence | Status |
|---|---|
| Actual Docker-to-printer TLS/MQTT connection | Confirmed by owner |
| Printer off/on detection and automatic reconnection | Confirmed by owner |
| Unrelated app availability during outage | Confirmed by owner |
| Fresh idle temperatures and two AMS unit layouts | Confirmed by owner |
| Offline/stale expiry and recovery | Confirmed by owner |
| Active and completed print telemetry | Not physically verified; synthetic tests only |
| Physical empty-slot/removal transitions | Not explicitly verified; synthetic tests only |
| Latest styling across desktop/mobile and both languages | Owner visual verification remains unrecorded |

Known protocol limitations remain: only observed operating states are mapped;
model/firmware and drying semantics are not guessed; ID-only slots retain unknown
occupancy; missing units expire rather than being assumed removed immediately.
The OS resolver timing limitation described above remains. These limitations and
the unverified manual scenarios prevent claiming every original acceptance
criterion has been physically demonstrated.

### AMS display aliases

`static/printer-page.js` contains the local `amsDisplayLabels` table. The configured
aliases are `0` → `AMS 2 Pro` and `128` → `AMS HT`. These are explicit presentation
aliases for this setup, not a universal model-detection rule. An alias takes
precedence over a reported model; other IDs use the reported model or generic
AMS label. The API identifiers and normalized hardware metadata are unchanged.

## Reviewed color synchronization with Inventory

Printer includes a collapsible **Compare with Inventory** workflow. Map each
reported AMS ID to one existing AMS inventory location, fetch a comparison,
check the displayed spool/material/before-and-after colors, select individual
changes and explicitly save them. No rows are selected automatically. Empty,
unknown, missing-spool, unchanged-color and unavailable-color rows cannot be
applied. Material-name differences are highlighted but do not modify material.
The workflow does not identify a physical spool automatically; the owner must
verify that the mapped inventory spool is the roll actually loaded.

The mapping is stored only in this browser under
`filamentdb.printer-location-mapping`. It is not shared across browsers or devices,
contains only application location IDs and local AMS IDs, and is separate from
printer display aliases. Every AMS and location may be mapped only once. Printer
slot 0 corresponds to inventory slot 1, and so on. Only AMS inventory locations
are eligible; a mapping cannot silently discard a reported higher slot.

`POST /api/printers/compare` accepts a list of `{unit_id, location_id}` mappings
and performs read-only comparison. The response includes signed, short-lived
approval rows. `POST /api/printers/colors` accepts only explicitly selected rows
and atomically updates their `filaments.color_hex` values. Both routes use the
existing app access boundary and same-origin write checks. There is no generic
MQTT command interface and no printer write operation.

The signature is process-local HMAC-SHA256 with a random backend key. Approval
expires after 120 seconds and is invalid after backend restart. At apply time,
the server checks fresh telemetry, occupied source slots, matching reported
color/material, current inventory spool identity, original color/material,
location kind and archived state. All rows are checked before any write, within
the HTTP-owned SQLite/MySQL write transaction and a locked telemetry snapshot.
Any conflict rejects the whole selection with HTTP 409. Fetch a new comparison
rather than retrying an old approval automatically.

Only color codes change: color names, material, weights, price, notes, locations,
active-slot labels, QR identity and consumption/print history are preserved.
Printer percentage estimates never become inventory grams. Empty printer slots
never empty, move or archive inventory rolls. No database migration, new grants,
service, secret, port or container configuration is needed. Browser mapping
storage failure is reported inline; synchronization is never automatic.
