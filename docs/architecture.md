# Architecture and code structure

[Back to README](../README.md)

`src/app.py` starts the server and runs migrations before the first request. Modules are divided by responsibility:

| Module | Responsibility |
|---|---|
| `config.py` | Project paths, default database path, and version |
| `database.py` | Database connections and repeatable SQLite migrations |
| `mysql_backend.py` | MySQL adapter and migrations |
| `http_server.py` | HTTP responses, write routes, and transactions |
| `http_reads.py` | Read routes, CSV exports, and static files |
| `i18n.py` | Language files, language selection, and API error translation |
| `validation.py` | Allowed spool fields and server-side validation |
| `filaments.py` | Creating and editing individual spools |
| `locations.py` | Locations, capacity, and active AMS slots |
| `prints.py` | Prints, images, and combined project consumption |
| `consumption.py` | Individual consumption and restoration |

The HTTP layer reads request bodies and parses 3MF uploads before taking the database write lock. Domain functions receive the transaction connection and never commit independently, so inventory, history, and derived AMS slots are saved together. SQLite spool IDs are assigned without reuse, and spool edits from the inventory form carry an `If-Match` value to detect changes since the form was opened.

The frontend uses JavaScript ES modules with explicit imports/exports, without TypeScript, a build step, or new package dependencies. HTML loads only `bootstrap.js` with `type="module"`; the browser follows relative imports. Importing feature modules does not start network requests or register UI handlers. `bootstrap.js` starts the app, which connects actions and initializes each feature.

| Frontend file | Responsibility |
|---|---|
| `core.js` | Shared DOM, formatting, URL, and HTTP helpers |
| `spool-option.js` | Compact spool and filament product presentation for pickers, print editing, and consumption history |
| `spool-picker.js` | Spool and product choices, plus shared search panel and keyboard behavior |
| `print-status.js` | Localized print status badges for dashboard and history views |
| `i18n.js` | Language catalogs, translation, locale, and language selector |
| `actions.js` | Coordinator callbacks without imports back into the app |
| `inventory-data.js` | Shared inventory and consumption snapshots; fetching without rendering |
| `usage-model.js` | Pure calculations, grouping, filtering, and sorting of consumption |
| `inventory.js` | Inventory cards, material overview, filters, and spool form |
| `dashboard.js` | Inventory overview, active spools, and statistics |
| `consumption.js` | Individual consumption, history, and history filters |
| `labels.js`, `label-list-model.js` | A4 selection, inventory entry to native label designs, and lazy shared profiles; `label-list-model.js` provides pure spool search helpers |
| `label-design.js`, `label-style.js`, `label-renderer.js`, `label-raster.js` | Native editable Phomymo v3 designs, rendering and pure monochrome raster conversion |
| `printer-definitions.js`, `printer-protocol-m220.js`, `printer-transport.js`, `printer-bluetooth.js`, `printer-usb.js`, `print-jobs.js` | Isolated M220 protocol, browser USB/BLE transports, copies, cancellation and write timeouts |
| `label-templates.js`, `label-template-settings.js` | Per-size template validation, literal variables, revision-aware saved designs and selected-spool preview UI |
| `label-print-dialog.js` | Private native editor, preview, local design persistence and print UI; see [native printing](native-printing.md) |
| `prints.js` | Shared draft and dialog for prints/waste; `PrintEditor` is the entry point for other features |
| `locations.js` | Locations, available capacity, and spool location fields |
| `projects.js`, `files.js`, `knowledge.js` | Projects/planning, file archive, and lessons learned |
| `app.js`, `bootstrap.js` | Navigation, shared updates, and startup |

Manufacturer reference data is separate from spool records: `src/material_profiles.py` creates and seeds `material_profiles` for SQLite and MySQL using the reviewed snapshot in `src/reference/bambu_filament_guide.json`. The read-only `/api/material-profiles` endpoint performs exact normalized manufacturer/material lookup. The QR workspace loads reference values on demand, caches them by manufacturer/material, limits concurrent requests, and ignores obsolete page responses. See [material profiles](material-profiles.md) for provenance, migration behavior, and the offline import workflow.

Each module has its own scope. Inventory and consumption snapshots are private in `inventory-data.js`, exposed through read-only getters with frozen API data; only data fetching replaces snapshots. Print drafts and QR selections are not exported. Projects, the file archive, and lessons learned use `PrintEditor` to open prints. `actions.js` receives coordinator callbacks at startup, letting features request updates without importing `app.js` back. The import graph has no circular dependencies. New JavaScript files must be added to the HTTP layer's explicit static-file allowlist. `static/package.json` enables ES modules for Node tests and requires no npm installation.

Frontend tests use Node's module loader and isolated DOM fixtures. `--experimental-vm-modules` is needed only for test fixtures; browser and Python/Docker operation need no extra settings. Existing regression tests get test-internal access to private bindings without adding test APIs to production files. Separate isolation tests load modules without this access and check private state, imports, deep links, and startup.

## See also

- [Development and testing](development.md)
- [Language files](localization.md)

The Administration route (`#admin`) owns browser-local language settings and shared build plate/category management, and remains below the scrollable primary navigation. Native label design and printing open from each individual inventory spool’s QR-code icon. A4 labels and shared templates remain on the QR labels page.

The `#build-plates` route redirects to `#admin/build-plates`; `#admin/categories` opens category management. Administration loads build plate and category data independently so a failure in one does not prevent the other sections from working. `loadKnowledgeCategories()` refreshes both the article filters and the management list without fetching article/print records; category mutation errors are shown in Administration. The lessons overview retains read-only category counts and filter buttons, and article/project dialogs retain their category/build plate selectors.

`administration.js` owns material type management and the read-only version/database information display. Material mutations refresh suggestions through the application coordinator. The underlying `src/materials.py` retains the existing name-based catalog, imports former HTML defaults once, and protects types used by inventory or explicit project material selections. Both SQLite and MySQL use the existing schema. Administration and the sidebar version display share `/api/version`; the database-type field describes the configured backend rather than the database-server version. Refreshing this information changes no data and reveals no connection details or credentials.

Administration presents five always-visible cards grouped into overview and shared lists. Language and version/database information share a row on wide screens and stack on narrow screens. Cards use normal section headers without accordion controls. Shortcut routes (`#admin/language`, `#admin/build-plates`, `#admin/materials`, `#admin/categories`, and `#admin/info`) scroll to their target card without changing form values. Browser-local preferences and shared data are labelled separately.

Administration checks database readability through the read-only `/api/system-status` endpoint on entering Administration and when refreshing information. The green/red indicator and SELECT duration are inside the database-type card. For SQLite the labels describe whether the database file can be read, rather than a server being online. SQLite probes open the existing file in read-only mode and never create a missing file or directory. The fixed `SELECT id FROM filaments LIMIT 1` is healthy even when it returns no row. Its duration in milliseconds measures only execution/fetch, excluding connection setup and close time or browser network latency. Failed probes return HTTP 503 without connection details or SQL error text. The last-check time is displayed; this is a checked snapshot, not continuous monitoring. Version information stays independent of database readability. Statistics are not collected or displayed. No migrations, grants, additional services, or deployment changes are required.

Administration is the final element in the sidebar, pinned below the scrollable primary navigation on desktop. The former status/refresh toolbar and its standalone-only reload button are removed. Browser installation continues through the manifest and local icons without a service worker or offline cache.

Shared label templates use `label-template-store.js` and `/api/label-templates`;
`src/label_templates.py` validates designs and owns optimistic revisions in the
`label_templates` table. HTTP writes retain the shared transaction boundary.

The full graphical label designer is vendored under `static/vendor/phomymo/`
from the pinned Phomymo commit. `phomymo-designer.js` owns the opaque-origin
iframe bridge and strict source/session/document validation;
`template-designer-dialog.js` saves shared templates with their opening
revision. `label-print-dialog.js` embeds the same editor for concrete spool
labels and requests a fresh snapshot before save/export/print. The sandbox
has no app database or hardware access. `src/designer_assets.py` is the explicit
asset/CORS/CSP allowlist. Locally bundled libraries and precompiled CSS avoid
CDN/runtime build dependencies; attribution and dependency licenses are in
`static/vendor/phomymo-NOTICE.txt`.

## Optional printer connectivity

See [Bambu Lab printer integration](printer-integration.md) for shared printer
profiles in Administration, trusted CA uploads, legacy environment migration,
network requirements and owner validation.

`printer_profiles.py` owns schema creation, validation, optimistic revisions,
credential retention and the redacted profile list. SQLite and MySQL migrations
preserve inventory. The HTTP layer owns profile write transactions and applies
connection changes only after commit. `printer_manager.py` serializes selection
and service replacement, reads the latest committed active profile and discards
old telemetry when its identity/revision changes. `printer_service.py` continues
to own the bounded connection lifecycle; `bambu_transport.py` accepts either a
legacy CA file or saved PEM bytes while retaining its chain and exact-CN gates.
The legacy environment parser is used only for one-time startup migration in the
application entry point's manager.

`printer-admin.js` owns the private model selection/editor, profile actions and
certificate upload. `printer-graphics.js` supplies original local SVG schematics.
Administration loads the redacted profiles and status through explicit imports;
no credentials are stored in browser storage or returned by a read endpoint.
The integration is disabled by default. The read-only status API is available;
the Printer page and compact Dashboard status link use this endpoint.

## Printer page and Dashboard status

`printer-page.js` renders the standalone `#printer` route and compact Dashboard
status link. Printer is the second primary navigation item, directly after
Dashboard. The app coordinator controls feature visibility without circular
imports. The module starts no work on import and owns private polling state.
It fetches `/api/printers/status` every three seconds after a completed request
only while Printer or Dashboard is active and the document is visible. Requests
have an eight-second timeout; navigation and visibility changes abort pending
requests and invalidate older responses. Only one request may be in flight.
Identical markup is not replaced; errors show inline status without toast loops.
The page reuses theme variables and responsive grids, and print progress uses
native accessible progress elements. Telemetry updates never reload inventory
or change registered print history. Danish and English catalogs include all
new interface text. Visual verification is performed by the owner.

AMS device illustrations and shared slot content are owned by `ams-graphics.js` and
shared by Printer and Locations. Single-slot units use the narrow cabinet;
multi-slot units use the wide cabinet. Shared `.ams-graphic` styling preserves
the same proportions at page-specific sizes. Individual spool illustrations
remain separate from the AMS device symbol.

`printer-sync.js` owns the private browser-local AMS/location mapping and reviewed
color-selection UI on Locations. `locations.js` owns the reviewed placement dialog and roll
suggestions. `printer_sync.py` signs comparison rows and validates color and
placement updates against fresh telemetry and current inventory. The HTTP layer
owns transaction/commit and uses the existing shared write serialization;
`PrinterManager.locked_snapshot()` protects service selection and telemetry during
comparison and apply. Signed approvals include the profile ID/revision; apply
also checks the committed selection during the handover window. Browser mappings
are scoped to the saved profile ID and switches invalidate existing previews.
This explicit user action is separate from read-only background status polling.


Spools store the material type and optional subtype separately. Administration
maintains two shared catalogs. Existing material names are preserved and
existing spools start with an empty subtype. A referenced subtype can be
renamed across its spools, but cannot be deleted while referenced. Printer
comparison uses the material type.
