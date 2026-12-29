"""SG-04: isolate index cost per retained card from the number of requests."""
from pathlib import Path
import sqlite3

schema = Path(__file__).resolve().parents[1] / "kernel/internal/workspace/empty_workspace.sql"
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=OFF")
db.executescript(schema.read_text())
db.execute("CREATE TEMP TABLE sizes AS SELECT name FROM sqlite_schema WHERE type='index' AND tbl_name='workspace_items'")


def sample(count, edits):
    size = db.execute("SELECT sum(pgsize) FROM dbstat WHERE name IN (SELECT name FROM sizes)").fetchone()[0]
    print(f"cards={count} updates={edits} index_bytes={size} bytes_per_card={size/count:.1f}")
    return size


# Only the metadata table and its indexes are measured. Use the same UUID
# widths and timestamps at each scale, with a fixed 75% generated rows.
previous = 0
for count in (1000, 10000, 100000):
    db.execute("""
        WITH RECURSIVE seq(i) AS (SELECT ? UNION ALL SELECT i+1 FROM seq WHERE i<?),
        fixture AS (SELECT i, CASE WHEN i%4!=0 THEN printf('%036d',i%40) END AS rule,
                    strftime('%Y-%m-%dT%H:%M:%S','2026-01-01',i||' minutes') AS stamp FROM seq)
        INSERT INTO workspace_items(id,board_id,parent_id,generated_by_rule_id,repeat_instance,
                                    trigger_at,due_at,sort,created_at,updated_at)
        SELECT printf('%036d',i+100),printf('%036d',i%10),rule,rule,rule IS NOT NULL,
               CASE WHEN rule IS NOT NULL THEN stamp END,stamp,i,stamp,stamp FROM fixture
    """, (previous + 1, count))
    baseline = sample(count, 0)
    previous = count

db.executemany("UPDATE workspace_items SET updated_at=? WHERE id=?",
               ((f"2027-01-{i%28+1:02}T00:00:00", f"{101:036}") for i in range(100000)))
assert db.execute("SELECT count(*) FROM workspace_items").fetchone()[0] == count
if sample(count, 100000) > baseline * 1.02:
    raise SystemExit("Index size grew by over 2% at fixed cardinality")
