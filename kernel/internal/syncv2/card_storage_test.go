package syncv2

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"
)

func TestCompactCardFields(t *testing.T) {
	now := int64(1800000000000)
	path := filepath.Join(t.TempDir(), "test.db")
	s := open(t, path, mac, &now)
	if _, err := s.db.Exec(`INSERT INTO v2_fields VALUES('card','one','title',cast('"A"' as blob),0,0,'baseline','baseline'),('card','one','flagged',cast('false' as blob),0,0,'baseline','baseline'),('card','one','extra',cast('null' as blob),0,0,'baseline','baseline'); INSERT INTO v2_versions VALUES('card','one',1)`); err != nil {
		t.Fatal(err)
	}
	if err := s.CompactCards(); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 6; i++ {
		op := remote(fmt.Sprint(i), now+int64(i), fmt.Sprintf("\"value%d\"", i))
		if _, err := s.Receive(op); err != nil {
			t.Fatal(err)
		}
	}
	other := Entity{"card", "two"}
	if _, err := s.Write("new", other, Fields{"title": json.RawMessage(`"hello"`), "flagged": json.RawMessage("true")}, 0); err != nil {
		t.Fatal(err)
	}
	s = open(t, path, mac, &now)
	if err := s.CompactCards(); err != nil {
		t.Fatal(err)
	}
	v, _, err := s.Read(card)
	if err != nil || len(v) != 3 || string(v["title"].Data) != `"value6"` || string(v["flagged"].Data) != "false" || string(v["extra"].Data) != "null" {
		t.Fatal(v, err)
	}
	v, _, err = s.Read(other)
	if err != nil || len(v) != 2 {
		t.Fatal(v, err)
	}
	var n int
	if err = s.db.QueryRow("SELECT count(*) FROM v2_fields WHERE entity='one'").Scan(&n); err != nil || n != 3 {
		t.Fatal(n, err)
	}
}
