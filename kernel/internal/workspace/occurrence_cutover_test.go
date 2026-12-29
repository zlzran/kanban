package workspace

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"github.com/google/uuid"
	"os"
	"path/filepath"
	"testing"
)

func TestSlotCutover(t *testing.T) {
	r := openSlotFixture(t, "mac")
	var path string
	if err := r.db.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&path); err != nil {
		t.Fatal(err)
	}
	p := makePermit(t, r, "slots2-"+uuid.NewString())
	if err := r.Close(); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"replica", "cursor", "generation", "valid", "restart"} {
		q := p
		switch key {
		case "replica":
			q.Replica = "wrong"
		case "cursor":
			q.CursorHash = "wrong"
		case "generation":
			q.Previous = "other"
		}
		raw, _ := json.Marshal(q)
		if err := os.WriteFile(path+".slots-v2", raw, 0600); err != nil {
			t.Fatal(err)
		}
		next, e := OpenReadWrite(path)
		if key != "valid" && key != "restart" {
			if e == nil {
				next.Close()
				t.Fatal("unsafe permit", key)
			}
			continue
		}
		if e != nil {
			t.Fatal(e)
		}
		var accepted int
		if e = next.db.QueryRow("SELECT EXISTS(SELECT 1 FROM metadata WHERE key='sync_protocol' AND value='2')").Scan(&accepted); e != nil || accepted != 0 {
			t.Fatal("legacy startup allowed", e)
		}
		if key == "valid" {
			if _, e = next.ExpandRecurrenceRule("new-series", "rule", 1, "2020-01-02T00:00:00Z", 3); e != nil {
				t.Fatal(e)
			}
		}
		if e = next.Close(); e != nil {
			t.Fatal(e)
		}
	}
}
func makePermit(t *testing.T, r *Repository, generation string) slotCutover {
	t.Helper()
	var p slotCutover
	var cursor string
	if err := r.db.QueryRow("SELECT workspace,replica,(SELECT value FROM metadata WHERE key='sync_v2_generation'),(SELECT cursor FROM v2_progress) FROM v2_identity").Scan(&p.Workspace, &p.Replica, &p.Previous, &cursor); err != nil {
		t.Fatal(err)
	}
	p.Generation = generation
	p.CursorHash = fmt.Sprintf("%x", sha256.Sum256([]byte(cursor)))
	return p
}

// The input is always a disposable copy made from a read-only snapshot.
func TestSlotRehearsePair(t *testing.T) {
	root := os.Getenv("YS_REHEARSAL")
	if root == "" {
		t.Skip("no pair")
	}
	gen := "slots2-" + uuid.NewString()
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	var prev slotCutover
	for _, name := range []string{"mac", "ios"} {
		path := filepath.Join(root, name+".copy")
		r, e := OpenReadWrite(path)
		check(e)
		p := makePermit(t, r, gen)
		if name == "ios" && (p.Replica == prev.Replica || p.Workspace != prev.Workspace || p.Previous != prev.Previous || p.CursorHash != prev.CursorHash) {
			t.Fatal("replicas not aligned")
		}
		prev = p
		check(r.Close())
		raw, e := json.Marshal(p)
		check(e)
		check(os.WriteFile(path+".slots-v2", raw, 0600))
		r, e = OpenReadWrite(path)
		check(e)
		if r.v2Generation != gen {
			t.Fatal("generation")
		}
		var n, bad int
		check(r.db.QueryRow("SELECT count(*) FROM cards").Scan(&n))
		check(r.db.QueryRow("SELECT count(*) FROM pragma_foreign_key_check").Scan(&bad))
		if bad != 0 {
			t.Fatal("foreign keys")
		}
		t.Log(name, n)
		if name == "mac" {
			check(r.ExportBootstrap(filepath.Join(root, "seed.sqlite")))
		}
		check(r.Close())
		r, e = OpenReadWrite(path)
		check(e)
		check(r.Close())
	}
}
