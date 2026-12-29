package workspace

import (
	"database/sql"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func statsPath(t *testing.T, r *Repository) string {
	t.Helper()
	var path string
	if e := r.db.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&path); e != nil {
		t.Fatal(e)
	}
	return path
}
func statsReopen(t *testing.T, path, root string) *Repository {
	t.Helper()
	start := time.Now()
	r, e := OpenReadWrite(path)
	if e != nil {
		t.Fatal(e)
	}
	r.stats.disk = &statsDisk{root: root}
	t.Log("open", time.Since(start))
	t.Cleanup(func() { r.Close() })
	return r
}
func TestStatisticsPersistence(t *testing.T) {
	r := openSlotFixture(t, "disk-cache")
	path, root := statsPath(t, r), t.TempDir()
	q := statsQuery()
	exec := func(s string) {
		t.Helper()
		if _, e := r.db.Exec(s); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO boards(id,project_id,title,created_at,updated_at) VALUES('b','','Demo','2020','2020');
 INSERT INTO cards(id,board_id,title,created_at,updated_at,flagged) VALUES
 ('x','b','X','2026-01-01T01:00:00.000Z','2026',1),
 ('y','board','Y','2026-01-02T01:00:00.000Z','2026',0)`)
	r.stats.disk = &statsDisk{root: root}
	compareStats(t, r, q)
	r.stats.disk.close()
	parts := len(r.stats.boards)
	check := func(want int) {
		t.Helper()
		next := statsReopen(t, path, root)
		compareStats(t, next, q)
		if got := next.stats.disk.hits; got != want {
			t.Fatalf("restored %d, want %d", got, want)
		}
		compareStats(t, next, TaskStatisticsRequest{Now: q.Now, TodayStart: q.TodayStart, WeekStart: q.WeekStart, MonthStart: q.MonthStart, YearStart: q.YearStart, Trend: &TaskTrendRequest{Metric: "backlog"}})
		next.stats.disk.close()
	}
	check(parts)
	exec("UPDATE workspace_items SET flagged=0 WHERE id='x'")
	check(parts - 1)
	exec("BEGIN;UPDATE workspace_items SET flagged=1 WHERE id='y';ROLLBACK")
	check(parts)
	list, _ := os.ReadDir(root)
	if len(list) != parts {
		t.Fatal("unexpected files", len(list))
	}
	if e := os.WriteFile(filepath.Join(root, list[0].Name()), []byte("broken"), 0600); e != nil {
		t.Fatal(e)
	}
	check(parts - 1)
	check(parts)
	exec("UPDATE boards SET status='archived' WHERE id='b'")
	check(0)
}
func TestStatisticsBootstrapClean(t *testing.T) {
	r := openSlotFixture(t, "export-local")
	dest := filepath.Join(t.TempDir(), "export.sqlite")
	if err := r.ExportBootstrap(dest); err != nil {
		t.Fatal(err)
	}
	d, err := sql.Open("sqlite", dest)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	var n int
	if err = d.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name GLOB 'local_stats_*'").Scan(&n); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	if err = r.db.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name GLOB 'local_stats_*'").Scan(&n); err != nil || n == 0 {
		t.Fatal(n, err)
	}
}

func verifyRestart(t *testing.T, r *Repository, q TaskStatisticsRequest) {
	t.Helper()
	root := r.stats.disk.root
	r.stats.disk.close()
	var size int64
	files, _ := os.ReadDir(root)
	for _, f := range files {
		info, _ := f.Info()
		size += info.Size()
	}
	next := statsReopen(t, statsPath(t, r), root)
	start := time.Now()
	got := indexedRead(t, next, q)
	t.Log("restore", time.Since(start), "hits", next.stats.disk.hits, "bytes", size)
	if next.stats.disk.hits != len(r.stats.boards) || !reflect.DeepEqual(got, indexedRead(t, r, q)) {
		t.Fatal("partial or inaccurate restore")
	}
}

// Two descendants of the same backup can have the same edit count, even
// though their actual contents diverged. Mirror a restore at the same path.
func TestStatisticsRestoredBranch(t *testing.T) {
	r := openSlotFixture(t, "stats-restore")
	root := t.TempDir()
	if _, err := r.db.Exec("INSERT INTO cards(id,board_id,title,created_at,updated_at) VALUES('x','board','Task','2020','2020')"); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "saved.sqlite")
	if _, err := r.db.Exec("VACUUM INTO ?", path); err != nil {
		t.Fatal(err)
	}
	twin := filepath.Join(t.TempDir(), "restored.sqlite")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(twin, data, 0600); err != nil {
		t.Fatal(err)
	}
	for i, name := range []string{path, twin} {
		next := statsReopen(t, name, root)
		edit := "flagged=1"
		if i == 1 {
			edit = "status='done'"
		}
		if _, err = next.db.Exec("UPDATE workspace_items SET " + edit + " WHERE id='x'"); err != nil {
			t.Fatal(err)
		}
		compareStats(t, next, statsQuery())
		next.stats.disk.close()
	}
}

func TestMobileStatisticsKeySurvivesSandboxRotation(t *testing.T) {
	a := mobileStatsKey("/var/mobile/A", "/private/var/mobile/A/Documents/p/data.sqlite")
	b := mobileStatsKey("/private/var/mobile/B", "/var/mobile/B/Documents/p/data.sqlite")
	if a != b || a == mobileStatsKey("/var/mobile/B", "/var/mobile/B/Documents/q/data.sqlite") {
		t.Fatal(a, b)
	}
	for _, p := range []string{"/var/mobile/AA/Documents/p/data.sqlite", "/var/mobile/A/../external/db", "/other/private/var/mobile/A/data.sqlite"} {
		if mobileStatsKey("/var/mobile/A", p) != p {
			t.Fatal("external file aliased", p)
		}
	}
}
