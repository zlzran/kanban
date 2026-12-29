"""Validate a cold migration and atomically install the sealed Mac database.
Never write SQLite rows in the active workspace. Keep both prior files.
"""
import hashlib, json, os, pathlib, sqlite3, subprocess, sys, tempfile
from contextlib import closing

os.umask(0o077)
P=pathlib.Path
def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)

def current():
    cfg=json.loads((P.home()/'Library/Application Support/移山看板/workspaces.json').read_text())
    return P(next(x['directoryPath'] for x in cfg['workspaces'] if x['id']==cfg['currentId'])).resolve(strict=True)

def digest(p):
    value=hashlib.sha256()
    with p.open('rb') as f:
        for buf in iter(lambda:f.read(1024*1024),b''):
            value.update(buf)
    return value.hexdigest()

def quiescent(path, allow_wal=False):
    require(not path.is_symlink() and path.is_file(),'Missing database')
    for suffix in (['-journal'] if allow_wal else ['-wal','-journal']):
        side=P(str(path)+suffix)
        require(not side.exists() or (side.is_file() and side.stat().st_size==0),'SQLite journal has uncheckpointed data')
    status=subprocess.run(['/usr/sbin/lsof','-t',str(path)],capture_output=True)
    require(status.returncode==1 and not status.stdout and not status.stderr,'Database may still be open')

def readonly(path, live=False):
    return closing(sqlite3.connect(path.as_uri()+('?mode=ro' if live else '?mode=ro&immutable=1'),uri=True))

def meta(db,key):
    return db.execute("select value from metadata where key=?",(key,)).fetchone()[0]

def verify(root):
    before=P((root/'final-backup.log').read_text().splitlines()[0])
    expected=json.loads((before/'verified.json').read_text())
    marker=json.loads((root/'final/marker.json').read_text())
    currentDir=current()
    live=currentDir/'data.sqlite'
    candidate=root/'final/mac/data.sqlite'
    quiescent(live, True)
    quiescent(candidate)
    require(marker['version']==2 and marker['workspaceId']==json.loads((root/'start.json').read_text())['id'],'Workspace changed')
    def stamp():
        return [(f, f.stat().st_ino, f.stat().st_size, f.stat().st_mtime_ns)
            for f in (live,P(str(live)+'-wal')) if f.exists() and f.stat().st_size]
    initial=stamp()
    with tempfile.TemporaryDirectory(dir=root) as td:
        clone=P(td)/'db'
        with readonly(live, True) as source,closing(sqlite3.connect(clone)) as target:
            source.backup(target,pages=1024)
            target.execute('PRAGMA journal_mode=DELETE')
        require(digest(clone)==expected['data.sqlite'],'A write occurred after the backup')
    for key,h in expected.items():
        if key!='data.sqlite':
            require(digest(currentDir/key)==h,'An attachment or workspace metadata changed')
    with readonly(live, True) as old, readonly(candidate) as mac,readonly(root/'final/phone.sqlite') as phone:
        for peer in [mac,phone]:
            require(meta(peer,'workspace_sync_id')==marker['workspaceId'] and meta(peer,'sync_protocol')=='2'
                and meta(peer,'sync_v2_generation')==marker['generation'],'Mismatched identity')
            require(peer.execute('PRAGMA quick_check').fetchone()==('ok',),'Integrity check failed')
            require(peer.execute('PRAGMA foreign_key_check').fetchone() is None,'Invalid relationships')
            for table in ['workspace_items','note_documents','projects','boards','habits','habit_checkins','focus_records']:
                sql='SELECT count(*) FROM '+table
                require(peer.execute(sql).fetchone()==old.execute(sql).fetchone(),table+' count differs')
        require(meta(mac,'replica_id')==meta(old,'replica_id')!=meta(phone,'replica_id'),'Replica check failed')
        require(meta(mac,'v2_baseline_sha256')==expected['data.sqlite'],'Wrong migration backup')
        print('Verified',old.execute('select count(*) from workspace_items').fetchone()[0],'items')
    quiescent(live, True)
    require(current()==currentDir and initial==stamp(),'Live workspace changed')
    if sys.argv[2]=='install':
        require((root/'phone-verified').read_text().strip()=='installed','Phone has not acknowledged installation')
        require(json.loads((root/'start.json').read_text())==json.loads((root/'end.json').read_text()),'Remote changes detected')
        # Preserve the entire original workspace, including WAL and local-only files.
        import ctypes
        saved=root/'original-v1'
        require(not saved.exists() and currentDir.stat().st_dev==root.stat().st_dev,'Cannot exchange directories')
        saved.mkdir(mode=0o700)
        for child in currentDir.iterdir():
            if child.name not in ('data.sqlite','data.sqlite-shm','data.sqlite-wal','data.sqlite-journal'):
                subprocess.run(['/bin/cp','-cRp',str(child),str(saved/child.name)],check=True)
        os.link(candidate,saved/'data.sqlite')
        quiescent(live, True)
        require(current()==currentDir and stamp()==initial,'Late change')
        swap=ctypes.CDLL(None,use_errno=True).renamex_np
        if swap(os.fsencode(currentDir),os.fsencode(saved),ctypes.c_uint(2))!=0:
            raise OSError(ctypes.get_errno(),'Directory exchange failed')
        candidate.unlink()
        print('Installed sealed V2 database at original path')

if __name__=='__main__':
    verify(P(sys.argv[1]).resolve(strict=True))
