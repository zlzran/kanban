package workspace

import (
	"archive/zip"
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

func TestLocalArchive(t *testing.T) {
	check := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	root := t.TempDir()
	dir := filepath.Join(root, "test")
	check(os.MkdirAll(dir+"/assets", 0700))
	check(os.WriteFile(dir+"/assets/item", []byte("one"), 0600))
	check(os.WriteFile(dir+"/workspace.json", []byte(`{"version":1,"id":"test","name":"T","createdAt":"now","lastOpenedAt":"now"}`), 0600))
	raw, e := os.ReadFile("empty_workspace.sql")
	check(e)
	db, e := sql.Open("sqlite", dir+"/data.sqlite")
	check(e)
	defer db.Close()
	_, e = db.Exec(string(raw) + `INSERT INTO metadata(key,value) VALUES('replica_id','old'),('workspace_sync_id','test');`)
	check(e)
	dest := root + "/test.zip"
	check(ExportLocalArchive(dir+"/data.sqlite", dest))
	if ExportLocalArchive(dir+"/data.sqlite", dest) == nil {
		t.Fatal("overwrite")
	}
	id, e := ExtractLocalArchive(dest, root+"/new")
	check(e)
	data, e := os.ReadFile(root + "/new/assets/item")
	check(e)
	if id != "test" || string(data) != "one" {
		t.Fatal(id)
	}
	r, e := OpenReadOnly(root + "/new/data.sqlite")
	check(e)
	defer r.Close()
	ident, e := r.SyncIdentity()
	check(e)
	if ident.ReplicaID == "old" {
		t.Fatal("reused replica")
	}
	f, e := os.Create(root + "/bad.zip")
	check(e)
	z := zip.NewWriter(f)
	_, e = z.Create("root/assets/../../outside")
	check(e)
	check(z.Close())
	check(f.Close())
	if _, e = ExtractLocalArchive(root+"/bad.zip", root+"/stage"); e == nil {
		t.Fatal("unsafe path")
	}
	for _, name := range []string{"stage", "outside"} {
		if _, e = os.Stat(root + "/" + name); !os.IsNotExist(e) {
			t.Fatal(name)
		}
	}
}
