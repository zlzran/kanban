"""Verify a private pre-migration backup. Never open a live or mutable WAL database."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import sqlite3


def verify(root):
    root = root.resolve(strict=True)
    manifest = json.loads((root / "verified.json").read_text())
    if "data.sqlite" not in manifest or "workspace.json" not in manifest:
        raise ValueError("Incomplete backup")
    for key, expected in manifest.items():
        path = root / key
        if not path.resolve(strict=True).is_relative_to(root) or path.is_symlink():
            raise ValueError("Invalid backup path")
        digest = hashlib.sha256()
        with path.open("rb") as file:
            for block in iter(lambda: file.read(1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() != expected:
            raise ValueError("Modified backup file")
    if (root / "data.sqlite-wal").exists():
        raise ValueError("Expected a standalone backup")
    db = sqlite3.connect((root / "data.sqlite").as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        if db.execute("PRAGMA quick_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("SQLite check failed")
        counts = Counter()
        targets = set()
        sources = set()
        rows = db.execute("""
            SELECT c.entity_type,c.entity_id,c.conflicting_fields_json,c.local_payload_json,
                   c.remote_payload_json,i.device_id,c.change_id
            FROM sync_conflicts c LEFT JOIN sync_inbox i ON i.change_id=c.change_id
            WHERE c.resolved_at IS NULL ORDER BY c.id""")
        fingerprint = hashlib.sha256()
        for row in rows:
            kind, key, fields, local, remote, source, _ = row
            fingerprint.update(json.dumps(row, separators=(",", ":")).encode())
            targets.add((kind, key))
            sources.add(source)
            counts[kind] += 1
            if not json.loads(fields) or not isinstance(json.loads(local), dict) or not isinstance(json.loads(remote), dict):
                raise ValueError("Incomplete conflict evidence")
        return {
            "files": len(manifest), "unresolved": sum(counts.values()), "entities": len(targets),
            "sources": len(sources), "kinds": dict(counts), "evidenceDigest": fingerprint.hexdigest(),
            "outstanding": db.execute("SELECT count(*) FROM sync_outbox WHERE synced_at IS NULL").fetchone()[0],
            "inbox": db.execute("SELECT count(*) FROM sync_inbox WHERE applied_at IS NULL").fetchone()[0]
        }
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("backup", type=Path)
    parser.add_argument("--expect", type=Path)
    args = parser.parse_args()
    report = verify(args.backup)
    if args.expect and report != json.loads(args.expect.read_text()):
        raise SystemExit("Backup evidence changed")
    print(json.dumps(report, sort_keys=True))
