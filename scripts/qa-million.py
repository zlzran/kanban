"""Disposable, full-schema capacity probe. No user files, network, or credentials."""
import argparse
import json
import platform
import subprocess
import sqlite3
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KERNEL = ROOT / "build/native/yishankanban-kernel"
SYNC_ID = "e1fadece-14b0-478b-936b-1cba0e931735"
NOW = "2026-01-01T00:00:00.000Z"
BOARD = "40b86b3a-e88c-4719-bc15-db52b506da2c"
RULE = "0a8b04ba-2d38-4b79-9ca9-cbaf14423e07"


def measure(scenario, total):
    started = time.monotonic()
    repeat = scenario == "SG-05"
    with tempfile.TemporaryDirectory(prefix=scenario) as directory:
        path = Path(directory) / "data.sqlite"
        wal = Path(str(path) + "-wal")
        def kernel(source, *args):
            subprocess.run([KERNEL, "--workspace", source, "--sync-id", SYNC_ID, *args], check=True)
        kernel(path, "--allow-writes", "--create-local", "Capacity fixture")
        db = sqlite3.connect(path)
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES(?,'',?,?,?)", (BOARD,"Load",NOW,NOW))
        if repeat:
            db.execute("""INSERT INTO cards(id,board_id,title,card_type,repeat_enabled,repeat_unit,repeat_start,created_at,updated_at)
                        VALUES(?,?, 'Daily review','recurrence_rule',1,'minute','2026-01-01T00:00',?,?)""",(RULE,BOARD,NOW,NOW))
        db.commit()
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        base = last = path.stat().st_size
        peak = peak_wal = 0
        print(json.dumps(dict(test=scenario,host=platform.machine(),sqlite=sqlite3.sqlite_version,
                              baseline=base,rows=total,now=NOW,attachments=0,cloudObjects=0)),flush=True)
        common = """WITH RECURSIVE numbers(n) AS (VALUES(?) UNION ALL SELECT n+1 FROM numbers WHERE n<?),
          items AS (SELECT n, strftime('%Y-%m-%dT%H:%M','2026-01-01',n||' minutes') AS slot FROM numbers) """
        if repeat:
            insert = common + """INSERT INTO cards(id,board_id,parent_id,generated_by_rule_id,title,sort,trigger_at,
                  repeat_instance,repeat_cycle_interval,repeat_cycle_unit,created_at,updated_at)
              SELECT 'occ_'||?||'_'||replace(replace(replace(slot,'-',''),'T',''),':','')||'00',
                    ?,?,?,'Daily review',n,slot,1,1,'minute',?,? FROM items"""
            args = (RULE,BOARD,RULE,RULE,NOW,NOW)
        else:
            insert = common + """INSERT INTO cards(id,board_id,parent_id,title,content,sort,created_at,updated_at)
              SELECT printf('00000000-0000-4000-8000-%012d',n),?,
                  CASE WHEN n%5=0 THEN printf('00000000-0000-4000-8000-%012d',n-1) END,
                  printf('Task %07d',n),'Review next task',n,?,? FROM items"""
            args = (BOARD,NOW,NOW)
        for end in range(10000,total+1,10000):
            with db:
                db.execute(insert,(end-9999,end,*args))
            peak_wal = max(peak_wal,wal.stat().st_size)
            peak = max(peak,path.stat().st_size+wal.stat().st_size)
            assert db.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] == 0
            size = path.stat().st_size
            print(json.dumps(dict(rows=end,bytes=size,delta=size-last,seconds=round(time.monotonic()-started,2))),flush=True)
            last = size
        db.close()
        db = sqlite3.connect(path)
        db.execute("PRAGMA foreign_keys=ON")
        assert db.execute("PRAGMA quick_check").fetchone()==("ok",)
        assert not db.execute("PRAGMA foreign_key_check").fetchone()
        assert db.execute("SELECT count(*) FROM cards WHERE card_type='task'").fetchone()[0]==total
        before = path.stat().st_size
        page = db.execute("SELECT id,sort FROM cards WHERE board_id=? AND sort>? ORDER BY sort,id LIMIT 100",(BOARD,total//2)).fetchall()
        assert len(page)==100 and page[-1][1]==total//2+100
        assert db.execute("SELECT rowid FROM cards_fts WHERE cards_fts MATCH ? LIMIT 1",("review",)).fetchone()
        if repeat:
            assert db.execute("SELECT count(DISTINCT trigger_at) FROM cards WHERE generated_by_rule_id=?",(RULE,)).fetchone()[0]==total
        for low in range(0, total, 10000):
            with db:
                db.execute("""UPDATE cards SET content='Completed sample',execution_status='done',status='done',
                        record_version=record_version+1 WHERE id IN
                        (SELECT id FROM workspace_items WHERE board_id=? AND sort>? AND sort<=?
                         AND CAST(sort AS INTEGER)%100=0)""",(BOARD,low,low+10000))
            peak_wal = max(peak_wal,wal.stat().st_size)
            peak = max(peak,path.stat().st_size+wal.stat().st_size)
            db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        assert db.execute("SELECT count(*) FROM cards WHERE execution_status='done' AND record_version=2 AND content='Completed sample'").fetchone()[0]==total//100
        assert db.execute("SELECT count(*) FROM cards_fts WHERE cards_fts MATCH 'Completed'").fetchone()[0]==total//100
        peak_wal = max(peak_wal,wal.stat().st_size)
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        usage = dict(db.execute("SELECT name,sum(pgsize) FROM dbstat GROUP BY name"))
        report = dict(test=scenario,bytes=before,delta=before-base,peak=peak,peakWal=peak_wal,
                      editedDelta=path.stat().st_size-before,free=db.execute("PRAGMA freelist_count").fetchone()[0],
                      usage=usage,elapsed=round(time.monotonic()-started,1))
        replica = db.execute("SELECT value FROM metadata WHERE key='replica_id'").fetchone()[0]
        db.close()
        target = Path(directory) / "device.sqlite"
        kernel(path,"--export-bootstrap",target,"--restore-through","{}")
        peer = sqlite3.connect(target.as_uri()+"?mode=ro", uri=True)
        assert peer.execute("SELECT value FROM metadata WHERE key='workspace_sync_id'").fetchone()[0]==SYNC_ID
        assert peer.execute("SELECT value FROM metadata WHERE key='replica_id'").fetchone()[0]!=replica
        assert peer.execute("SELECT count(*) FROM cards WHERE card_type='task'").fetchone()[0]==total
        assert peer.execute("SELECT count(*) FROM cards WHERE execution_status='done' AND record_version=2 AND content='Completed sample'").fetchone()[0]==total//100
        assert not peer.execute("PRAGMA foreign_key_check").fetchone()
        peer.close()
        report.update(peerBytes=target.stat().st_size,peerVerified=True,peak=peak)
        print(json.dumps(report),flush=True)
        if total==1000000 and (before-base if repeat else peak) > (150000000 if repeat else 1000000000):
            raise SystemExit("capacity target exceeded")


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("scenario",choices=["SG-04","SG-05"])
    parser.add_argument("--rows",type=int,default=1000000)
    args=parser.parse_args()
    if args.rows<10000 or args.rows%10000: parser.error("use 10000-row batches")
    measure(args.scenario,args.rows)
