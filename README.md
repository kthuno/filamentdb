# Filament DB

Filament DB was built around the questions that come up before a 3D print. Is there enough filament left in the right colour? Where is that spool stored? Which settings worked the last time the part was printed?

The application brings filament inventory, print planning, and lessons learned together in one self-hosted web app. A spool can be scanned at the printer, a project can be planned at a desk, and the same inventory and print history are available on both devices.

![Filament DB dashboard showing inventory totals, active spools, and consumption statistics](docs/images/dashboard.png)

See [Filament catalog](docs/catalog.md) for live Bambu variants, shared product links, and inventory linking.

## From spool to finished print

- **Find what you have.** See how much filament is left on each spool, where it is stored, and what is loaded in the AMS. Give each spool its own QR label so you can pull up its record by scanning it. [Inventory and locations](docs/inventory-and-locations.md)
- **Plan the next print.** Import a 3MF, choose a plate, and check its estimated filament needs against your inventory. Use the shopping list to keep track of what you need to order. [Projects and shopping](docs/projects-and-shopping.md)
- **Keep track of what you used.** Log a print against the spools it used and their remaining weights update together. Record failed prints and other waste to see where your filament went over time. [Prints and consumption](docs/prints-and-consumption.md)
- **Make the next attempt easier.** Keep original 3MF files with their notes and print history, and save what you learned about a material, model, or print setting for later. [File archive](docs/file-archive.md) · [Lessons learned](docs/lessons-learned.md)

## Get started

With Python 3.11 or later, run this from the project root.

```sh
python3 -m src.app
```

Open <http://127.0.0.1:49173>. The app creates an empty SQLite database at `data/filaments.sqlite3`. Local startup requires no external Python packages or frontend build step. You can install Filament DB through your browser and choose the interface language in Administration. Danish is the default. [Getting started](docs/getting-started.md) · [Localization](docs/localization.md)

## Printing and integrations

- **Spool labels.** Design shared label templates, look up Bambu material profiles, or print individual labels on a Phomemo M220 over USB or Bluetooth. [Label templates](docs/label-templates.md) · [Material profiles](docs/material-profiles.md) · [Native M220 printing](docs/native-printing.md)
- **Bambu Lab printers.** Set up optional LAN connectivity in **Administration → Printers** to see printer status in the app. Existing installations with legacy environment settings can follow the migration guide. [Printer integration](docs/printer-integration.md)
- **Suggestions from print notes.** Optionally connect OpenAI to generate suggestions you can review before saving. [AI suggestions](docs/ai-suggestions.md)

## Hosting and backups

The Docker setup publishes port **49173** on localhost. Filament DB has no built-in login. An existing nginx instance can provide HTTPS and access control. SQLite is the default backend, and MySQL 8.4 is available for production. [Deployment and updates](docs/deployment.md) · [Nginx example](docs/deployment.md#nginx-reverse-proxy-example) · [MySQL setup](docs/mysql.md)

Back up both the database and the file archive to preserve inventory, print history, and original 3MFs. Use CSV when you need an inventory export. [Backup and restore](docs/backup.md)

## Development

Filament DB uses Python and browser-native JavaScript modules. The development guide covers local setup and test commands, and [AGENTS.md](AGENTS.md) records repository conventions. [Architecture](docs/architecture.md) · [Development and testing](docs/development.md) · [GitHub and release setup](docs/repository-settings.md)

See the contributing guide for pull requests and the security policy for private vulnerability reporting. [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md)

## License


Copyright (c) 2026 Kasper Thunø, creator of Filament DB.

Except for third-party components identified under their own licenses,
Filament DB is licensed under the [GNU Affero General Public License,
version 3 only (AGPL-3.0-only)](LICENSE).

Commercial use, sale, and paid hosting are permitted under the license.
Redistribution of covered works requires preserving the copyright and license
notices and providing the corresponding source code as required by the AGPL.
Modified covered works must remain under the AGPL when distributed. If you
modify the program and let users interact with it remotely over a computer
network, you must prominently offer those users access to the corresponding
source code of that version at no charge, as required by section 13.
These obligations limit proprietary derivatives; they do not prohibit
commercial use. See LICENSE for the full terms and warranty disclaimer.

Third-party components retain their own licenses. In particular,
[the bundled QR code generator](static/vendor/qrcodegen.js) by Project Nayuki
remains MIT-licensed; its license notice must be preserved.
