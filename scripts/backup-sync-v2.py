"""Capture a private Mac migration backup without modifying the active DB."""
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import tempfile
import subprocess
import sys
import os

os.umask(0o077)
base = Path.home() / "Library/Application Support/移山看板"
def current():
    index = json.loads((base/'workspaces.json').read_text())
    return Path(next(x['directoryPath'] for x in index['workspaces'] if x['id']==index['currentId'])).resolve(strict=True)

def inventory():
    files = [source/'workspace.json']
    assets = source/'assets'
    if assets.is_symlink():
        raise ValueError("Linked asset directory")
    for item in assets.rglob('*'):
        if item.is_symlink() or not (item.is_file() or item.is_dir()):
            raise ValueError("Unsupported asset")
        if item.is_file():
            files.append(item)
    result = {}
    for path in files:
        if path.is_symlink():
            raise ValueError("Linked metadata")
        stat = path.stat()
        result[path.relative_to(source)] = (stat.st_ino,stat.st_size,stat.st_mtime_ns)
    return result

def checksum(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):
            h.update(block)
    return h.hexdigest()

source = current()
parent = base/'migration-backups'
parent.mkdir(exist_ok=True,mode=0o700)
root = Path(tempfile.mkdtemp(prefix='s5-',dir=parent))
print(root,flush=True)
files=inventory()
db=sqlite3.connect((source/'data.sqlite').as_uri()+'?mode=ro',uri=True)
out=sqlite3.connect(root/'data.sqlite')
try:
    before=db.execute("PRAGMA data_version").fetchone()
    db.execute("BEGIN")
    identity=db.execute("SELECT value FROM metadata WHERE key='workspace_sync_id'").fetchone()[0]
    if not identity or current()!=source:
        raise RuntimeError("Workspace identity changed")
    if os.environ.get("YISHAN_CONFIRM_CLOUD_CURSOR") == '1':
        subprocess.run(["node_modules/.bin/electron","build/native/s5-check.cjs"],check=True,
                       env={**os.environ,"YISHAN_EXPECT_SYNC_ID":identity})
    db.backup(out,pages=1024)
    out.execute('PRAGMA journal_mode=DELETE')
    db.rollback()
    if os.environ.get("YISHAN_CONFIRM_CLOUD_CURSOR") == '1' and before!=db.execute('PRAGMA data_version').fetchone():
        raise RuntimeError('Active workspace changed during cloud verification or backup')
finally:
    out.close()
    db.close()
manifest={'data.sqlite':checksum(root/'data.sqlite')}
for name in files:
    target=root/name
    target.parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(source/name,target)
    manifest[str(name)]=checksum(source/name)
if current()!=source or files!=inventory():
    raise RuntimeError('Workspace or assets changed during backup')
(root/'verified.json').write_text(json.dumps(manifest))
report=subprocess.check_output([sys.executable,str(Path(__file__).with_name('audit-sync-v2-backup.py')),str(root)])
(root/'conflict-audit.json').write_bytes(report)
print(report.decode())
