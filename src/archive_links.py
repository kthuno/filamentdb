"""One-time recovery of file provenance from surviving planned projects."""

import json


def archive_has_plate(metadata, plate_id):
    return isinstance(plate_id, str) and any(
        plate["id"] == plate_id for plate in json.loads(metadata)["plates"]
    )


def backfill_print_archive_links(conn):
    if conn.execute(
        "SELECT name FROM migrations WHERE name='print_archive_links'"
    ).fetchone():
        return
    conn.execute("""UPDATE prints SET archive_file_id=(
        SELECT p.archive_file_id FROM projects p
        JOIN archive_files f ON f.id=p.archive_file_id
        WHERE p.print_id=prints.id ORDER BY p.id LIMIT 1)
        WHERE archive_file_id IS NULL""")
    conn.execute("INSERT INTO migrations (name) VALUES ('print_archive_links')")


def backfill_print_archive_plates(conn):
    if conn.execute(
        "SELECT name FROM migrations WHERE name='print_archive_plates'"
    ).fetchone():
        return
    rows = conn.execute("""SELECT pr.id, p.metadata AS project_metadata, f.metadata
        FROM prints pr
        JOIN projects p ON p.print_id=pr.id AND p.archive_file_id=pr.archive_file_id
        JOIN archive_files f ON f.id=pr.archive_file_id
        WHERE pr.archive_plate_id IS NULL AND (
            SELECT COUNT(*) FROM projects other
            WHERE other.print_id=pr.id AND other.archive_file_id=pr.archive_file_id
        )=1""").fetchall()
    for row in rows:
        plate_id = json.loads(row["project_metadata"])["plate"]["id"]
        if archive_has_plate(row["metadata"], plate_id):
            conn.execute(
                "UPDATE prints SET archive_plate_id=? WHERE id=?",
                (plate_id, row["id"]),
            )
    conn.execute("INSERT INTO migrations (name) VALUES ('print_archive_plates')")
