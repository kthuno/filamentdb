# Filament catalog

Open **Catalog** and choose **Reload catalog** to retrieve the latest published
variant data from [Bambu Filaments](https://piitaya.github.io/bambu-filaments/).
The server needs outbound HTTPS access to `piitaya.github.io`. The catalog uses
[Piitaya's JSON feed](https://piitaya.github.io/bambu-filaments/filaments.json),
which combines RFID variant data with
[BambuStudio color data](https://github.com/bambulab/BambuStudio/blob/master/resources/profiles/BBL/filament/filaments_color_codes.json).

The app keeps the last successful import in its existing SQLite or MySQL
database. Reloads preserve local product links, and variants absent from a
successful reload remain available to linked spools. Their catalog cards show
that the source withdrew them. RFID variants with the same SKU, product,
material, colors, and weight share one card and product link. The card lists
all RFID codes and includes inventory from each variant.

- Combine the material buttons, subtype picker, and search to narrow the catalog.
  Subtype options come from the catalog product names, such as Basic for PLA Basic.
- **Create spool** opens the standard editor with the variant reference and
  product defaults. The selected inventory material, observed color, weight,
  purchase details, location, and usage belong to the spool.
- **Link existing spools** suggests active variants for matching Bambu RFID IDs
  or SKUs. A SKU can identify several variants, so review each proposed link.
  Enter an RFID variant ID to link a Bambu spool without a match.
- A single existing product link moves to the catalog when the spools are
  linked. If the selected spools and the variant have conflicting links,
  review the source links and edit the spool or catalog link before retrying.
- **Edit product link** updates the link for every spool connected to the
  variant. Inventory, CSV, labels, and planning receive the shared product ID
  and URL. Existing spool IDs, QR links, locations, and usage are preserved.

Physical AMS mapping and reconciliation live under **Locations → AMS mapping**.
Catalog variants describe filament products and can be shared by multiple rolls.
