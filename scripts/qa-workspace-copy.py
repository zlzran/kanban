"""Explicit local opt-in. Snapshot only the selected database, never credentials from the app profile."""
import datetime, json, os, pathlib, sqlite3, sys, tempfile

def prepare():
    root = pathlib.Path.home() / 'Library/Application Support/移山看板/workspaces.json'
    manifest = json.loads(root.read_text())
    active = next(row for row in manifest['workspaces'] if row['id'] == manifest['currentId'])
    path = pathlib.Path(active['directoryPath']) / 'data.sqlite'
    out = pathlib.Path(tempfile.mkdtemp(prefix='ys-isolated-'))
    print(out, flush=True)
    src = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    copy = sqlite3.connect(out / 'probe.sqlite')
    try:
        src.backup(copy, pages=1024)
        configure(copy, out)
    finally:
        copy.close()
        src.close()

def configure(db, out):
    if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
        raise ValueError('Invalid copy')
    project, board, count = db.execute("""SELECT p.id,b.id,count(*) n FROM projects p
      JOIN boards b ON b.project_id=p.id JOIN workspace_items c ON c.board_id=b.id
      WHERE p.title='移山' AND p.deleted_at IS NULL AND p.archived_at IS NULL AND b.status='active'
      AND b.deleted_at IS NULL AND c.parent_id IS NULL AND c.lifecycle_status='normal' AND c.deleted_at IS NULL
      AND c.note_archived_at IS NULL AND c.status!='deleted' AND c.id NOT GLOB 'ys-home-v1:*'
      AND c.card_type IN ('task','directory','recurrence_rule')
      GROUP BY p.id,b.id HAVING n>0 ORDER BY n DESC,b.id LIMIT 1""").fetchone()
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
    (out/'probe.json').write_text(json.dumps(dict(project=project,board=board,count=str(count),stamp=stamp)))

if __name__ == '__main__':
    prepare()
