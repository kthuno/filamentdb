# Bambu Lab printer connectivity

[Back to README](../README.md)

Configure shared printer profiles in **Administration → Printers**. Expand
**Choose a model** to see available models; saved printers remain visible. Select a
model illustration, name the printer and save it. A profile can be saved before
its connection is configured. Edit it to enter the backend-reachable IP address
or hostname, serial number and LAN Access code from the printer settings.
Under **TLS certificate and port**, upload a trusted PEM certificate bundle
(`.cer`, `.pem` or `.crt`, maximum 32 KiB). Port 8883 is the default.
Enable **Activate this printer when saving** or use **Activate** on a saved
profile. Exactly one profile can be active; activating another deactivates the
previous one atomically. Save, deactivate, switch and delete take effect without
restarting the app. A successful save means the settings were stored; inspect
the connection status to verify TLS/MQTT connectivity.

The catalog includes A1 mini, A1, P1P, P1S, P2S, X1, X1 Carbon, X1E, X2D, H2S,
H2D, H2D Pro and H2C. Illustrations are original local SVG schematics of printer
families, not product photographs. Model selection labels the connection; it
does not enable additional protocol capabilities or assert firmware support.
Only X2D with AMS 2 Pro and AMS HT has been physically verified by the owner.
Other models use the same bounded LAN status transport and remain unverified.
See the [official P2S/H2 series overview](https://blog.bambulab.com/the-icon-redefined-meet-the-p2s-a-completely-reengineered-version-of-the-ultra-productive-p1-series/)
and [X2D announcement](https://blog.bambulab.com/xcellence-made-simple-bambu-lab-presents-the-x2d/).

## Requirements and storage

The backend/container must reach the selected printer on outbound TCP 8883
(or its explicitly configured TLS port). No inbound internet port forwarding,
host networking, Docker socket, new database grants or nginx changes are needed.
Do not change printer operating modes automatically. LAN access availability
may depend on model, firmware and printer settings.

Direct Python startup requires `python3 -m pip install -r requirements-printer.txt`.
The Docker image already includes the pinned dependency. New installations need
no printer environment variables, runtime mounts or Compose overrides.

Repeatable SQLite/MySQL migrations create `printer_profiles` and a one-time
migration marker. Existing inventory and history are preserved. Profiles,
including access codes and uploaded certificates, are stored in the application
database. Access codes are stored without application-level encryption; protect
the database, MySQL connection and backups as credentials. The app has no login:
anyone with app access can change profiles. Keep its existing network boundary.
The access code can permit more than status access on the printer, although
this integration only subscribes to status and requests a fixed snapshot.

The profile API returns serial numbers and host addresses for editing but never
returns access codes or certificate contents. Empty code/certificate fields on
edit retain the stored values. Delete the profile to erase its stored credentials
from the live database; historical backups may retain them. Credentials are
never placed in localStorage. Original telemetry remains in bounded memory only.

## Profile API

`GET /api/printers` returns the model catalog and redacted `profiles`, including
`id`, `revision`, `name`, `model`, `host`, `serial`, `port`, `enabled`,
`has_access_code` and `has_certificate`. `POST /api/printers` creates a profile.
`PUT /api/printers/{id}` replaces editable fields and requires the opening
`revision`; `DELETE /api/printers/{id}` requires `{revision}`. Stale revisions
return HTTP 409. Writes retain the existing same-origin checks and shared write
transaction boundary. Activating a profile also changes the previous active
profile's revision, preventing a stale editor from silently reactivating it.

Create/update fields are `name`, model catalog `model` ID, `host`, `serial`,
`access_code`, `ca_pem`, integer `port` and boolean `enabled`. Connection fields
may be empty for an inactive draft; activation requires all of them. Empty
`access_code`/`ca_pem` on update preserve stored values. Responses use no-store
caching. Updating printer profiles never synchronizes inventory slots or changes
filament, consumption or print records.

## Trusted certificate installation

The manufacturer bundle is not redistributed in the repository or image.
Obtain it independently of the printer from the pinned official Bambu Studio
[source](https://github.com/bambulab/BambuStudio/blob/f75448910c279287556ff8347606c87138c22347/resources/cert/printer.cer),
commit `f75448910c279287556ff8347606c87138c22347`. Expected SHA-256:
`36f2bcee347ec7adce719b5fd350099591a4d3d0ec4e039c7019890d78e152a0`.
The file contains five PEM certificates despite its `.cer` extension.
Download the raw file to your computer, independently verify its checksum, then
upload it in Administration. Existing owners can upload their already trusted
`ca.pem`. No private key is needed or accepted. Never obtain a trust anchor from
an unverified printer. The server validates PEM parsing before saving; the live
TLS connection still checks certificate validity, chain and exact serial CN.

For updates, independently review a new official upstream commit, certificate
subjects/validity and checksum. Upload the reviewed replacement and save the
profile; its connection restarts with a fresh telemetry cache. Trust is never
updated automatically or bypassed after a validation failure.

## Migration from environment settings

On the first upgraded startup, keep the existing exported `BAMBU_*` variables
and, for Docker, the legacy environment forwarding plus its CA/secret mount.
The former `compose.printer.yaml` is no longer shipped. If migration has not yet
completed, preserve a private copy of that override before upgrading. In an
existing checkout it can be recovered from the previous release:

```sh
mkdir -p local
git show a96af6f:compose.printer.yaml > local/compose.printer-migration.yaml
```

Temporarily use `compose.yaml:compose.mysql.yaml:local/compose.printer-migration.yaml`
in `COMPOSE_FILE` for a MySQL installation (omit `compose.mysql.yaml` only when
already using SQLite). Preserve the existing runtime directory setting and
credentials for that first upgraded startup. Startup imports
a valid enabled legacy configuration into a generic **Bambu Lab** profile,
including the existing code and CA bytes, within a database transaction. Select
the actual model later in Administration; migration does not guess it from the
serial. No legacy values are included in responses or logs. An invalid legacy
configuration logs only `printer_legacy_import_error`; correct it or create the
profile through Administration. Import never overwrites existing profiles.

After confirming the saved profile and connection in Administration, remove
`BAMBU_ENABLED`, `BAMBU_HOST`, `BAMBU_PORT`, `BAMBU_SERIAL`, `BAMBU_ACCESS_CODE`,
`BAMBU_ACCESS_CODE_FILE`, `BAMBU_CA_FILE` and `BAMBU_RUNTIME_DIRECTORY` from the
private deployment env file. Remove the private migration override (and any stale
`compose.printer.yaml` reference) from `COMPOSE_FILE`,
keeping the environment's existing database selection (for example,
`compose.yaml:compose.mysql.yaml`). Recreate the application through the normal
deployment workflow when ready to remove the old container environment/mount.
After recreating the app without the old mount and confirming the stored profile
still connects, the former certificate/secret directory and private migration
override can be removed from the server. New setups configure profiles directly
in Administration and do not need this transition.
No automatic edit to private env files or production deployment is performed.
A persistent migration marker prevents deleted/deactivated profiles from being
restored by stale environment values on a later restart.

## Connection status and owner validation

The Printer page and compact Dashboard card show the selected printer name and
normalized status. The administration list offers a refresh button. No printer
controls, camera access, inventory deductions or new network listeners are added.
Printer availability does not affect app health. Anyone with app access can view
normalized status, including current print names.

Expected events are `printer_connecting`, `printer_subscribing`, and
`printer_connected`. Connected means TLS identity validation, MQTT authentication
and successful subscription; it does not verify physical printing.
Certificate/authentication/configuration failures stop retries. Correct the
profile and save to restart its connection. Temporary outages retry with jitter
from about 2 seconds to at most 120 seconds. Events are logged at most once per
minute per code and contain no raw payloads or third-party errors.

The owner performs visual checks and physical connection/off-on checks. Automated
tests use disposable databases and synthetic loopback TLS/MQTT brokers; they never
connect to a real printer or inspect production settings.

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
installations expose one entry with the application-owned ID `primary`, plus
`profile_id`, configured `name`, and `configured_model`; none derive from a serial.
Only the active profile supplies telemetry. Switching profiles clears the cache.

Each entry contains:

| Field | Contents |
|---|---|
| `connection` | `status`, ISO UTC `last_updated_at`, boolean `stale` |
| `printer` | `model`, `firmware_version`, normalized `state`, `speed_mode`, and nozzle diameter, material, and active side when available |
| `job` | `name`, `progress_percent`, `remaining_minutes`, `current_layer`, `total_layers`, `phase`, `estimated_finish_at`, `active_filament` |
| `fans` | Part, auxiliary, chamber exhaust, and hotend cooling percentages when reported |
| `temperatures` | Nozzle/bed `current` and `target`, chamber `current` |
| `ams_units` | Local `id`, `model`, `temperature`, `humidity_level`, `humidity_percent`, `slots` |
| AMS slot | Local `id`, `occupied`, `material`, `description`, `color`, `remaining_percent` |

Unavailable values are null, never synthetic zero. Numeric strings are accepted
for verified numeric fields; booleans, nonfinite/out-of-range values and invalid
field types are rejected. Job name and product strings are bounded and exclude
control characters; clients must still escape all printer-supplied strings.
RGBA color is normalized to six-digit RGB; alpha does not imply a verified
transparent-material classification. Remaining filament is a printer estimate
in percent, never measured inventory grams. `humidity_percent` uses the reported
AMS `humidity_raw` value (0–100) and is displayed as `% RH` when available;
otherwise the UI shows the reported `humidity_level`, without converting it to
a percentage. See the [upstream field reference](https://synman.github.io/bambu-printer-manager/data-dictionary/#humidity_raw).
The Printer page shows the estimated finish in the browser's local time. It
uses the timestamp of the remaining-time report, so other telemetry updates do
not push the estimate forward. The active filament highlights its AMS slot when
the reported tray matches the current AMS data. The active filament card uses the spool name and material from the corresponding inventory location and slot when an AMS-to-location mapping has been saved in the current browser. Supported phase codes, speed
modes, nozzle readings, and fan speeds appear when the printer reports them.
[Telemetry field reference](https://synman.github.io/bambu-printer-manager/data-dictionary/)

Drying values, packed extruder temperatures and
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
For owner validation, deploy with the environment’s normal database selection,
activate a profile in Administration, then inspect `/api/printers/status`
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
owner; automated synthetic tests cover those states. Profile administration uses
the database tables and credential storage described above.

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

Locations includes a collapsible **AMS mapping** workflow. Map each
reported AMS ID to one existing AMS inventory location, fetch a comparison,
check the displayed spool/material/before-and-after colors, select individual
changes and explicitly save them. No rows are selected automatically. Empty,
unknown, missing-spool, unchanged-color and unavailable-color rows cannot be
applied. Material-name differences are highlighted but do not modify material.
Catalog-linked spools take their color from the catalog. AMS comparison still shows
reported color, and catalog-linked colors are excluded from color updates.
The workflow does not identify a physical spool automatically; the owner must
verify that the mapped inventory spool is the roll actually loaded.

The mapping is stored only in this browser under
`filamentdb.printer-location-mapping.<profile_id>`. Each saved printer has its own mapping; the old unscoped key is not reused for new profiles. It is not shared across browsers or devices,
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
expires after 120 seconds and is invalid after backend restart or profile revision/selection change. At apply time,
the server checks fresh telemetry, occupied source slots, matching reported
color/material, current inventory spool identity, original color/material,
location kind and archived state. All rows are checked before any write, within
the HTTP-owned SQLite/MySQL write transaction and a locked telemetry snapshot.
Any conflict rejects the whole selection with HTTP 409. Fetch a new comparison
rather than retrying an old approval automatically.

Only color codes change: color names, material, weights, price, notes, locations,
active-slot labels, QR identity and consumption/print history are preserved.
Printer percentage estimates never become inventory grams. Empty printer slots
never empty, move or archive inventory rolls. Color synchronization itself needs no additional database tables, grants,
services, secrets, ports or container configuration. Browser mapping
storage failure is reported inline; synchronization is never automatic.

## Reviewed AMS placement updates

On **Locations**, use **Update from AMS** on an AMS 2 Pro or AMS HT card.
First link the physical unit to the location in **AMS mapping** on
the Locations page. The location action uses that browser's saved mapping.

For a reported occupied slot, the dialog suggests an inventory roll with the
same material and color. Among eligible rolls it prefers the lowest positive
remaining weight. Rolls assigned to another AMS slot are excluded from
automatic suggestions. You can manually select a roll and see its current
location and remaining weight. A reported empty slot with an inventory roll
suggests clearing the slot. Unknown occupancy leaves the slot unchanged.
Check the proposed roll IDs before approving, especially for identical rolls.
Saving applies the reviewed slot changes together, including swaps. A removed
roll returns to unassigned inventory unless it moves to another selected
slot. The roll's weight, history and QR identity stay with the roll.

Approval requires fresh printer data and a current comparison. If a reviewed
slot or selected roll's placement has changed, reopen the dialog. Placement
updates use the existing read-only printer connection and database grants.
