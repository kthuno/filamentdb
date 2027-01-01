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
- Choose **Color palette** under **Sort by** to order the filtered cards.
  Neutral colors run from dark to light, followed by hues starting at red.
  Multicolor variants use the first swatch color. Cards without a color appear last.
- **Create spool** opens the standard editor with the variant reference and
  product information. The catalog supplies manufacturer, material, subtype,
  color name, color, opacity, SKU and product link for a linked spool. The first
  catalog color is used for the inventory swatch. Weight, purchase details,
  location and usage belong to the individual spool.
- **Link existing spools** suggests active variants for matching Bambu RFID IDs
  or SKUs. Approve unambiguous matches together, or review the suggestions
  by product and deselect groups before approval. Search the manual review list
  for spools with ambiguous matches, conflicting product links or no match.
  Search by product, color, SKU, or RFID and choose from up to eight results.
  The picker starts with suggestions for the selected spool.
- A single existing product link moves to the catalog when the spools are
  linked. If the selected spools and the variant have conflicting links,
  review the source links and edit the spool or catalog link before retrying.
- **Edit product link** updates the link for every spool connected to the
  variant. Inventory, CSV, labels, and planning receive the shared product ID
  and URL. The spool editor displays the linked product with a direct catalog
  link and read-only catalog fields. Existing spool IDs, QR links, locations,
  and usage are preserved.

Physical AMS mapping and reconciliation live under **Locations → AMS mapping**.
Catalog variants describe filament products and can be shared by multiple rolls.
