# Live Catalog Implementation Plan

> For agentic workers: use the Superpowers executing-plans workflow for the steps below.

**Goal** — Share Bambu product information between the live catalog and individual inventory spools.

**Architecture** — Fetch Piitaya's JSON outside the database transaction and replace the active catalog atomically. Store local links separately from imported metadata in each catalog row. Link spools by RFID variant ID and resolve shared SKU and URL in inventory and planning reads.

**Tech stack** — Python standard library, SQLite, MySQL and native JavaScript.

- [x] Add tests for source validation, reload, linking and link conflicts. Integrate the schema and endpoints with existing transaction boundaries.
- [x] Add a localized catalog route and reuse the spool editor for creation. Verify CSV and existing inventory callers share the effective product values.
- [x] Move physical AMS configuration to Locations. Run the repository checks and update the knowledge graph.
