package syncv2

import (
	"database/sql"
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
)

// Only kernel-generated IDs participate. Arbitrary client retry keys cannot
// be discarded without losing their original result and reuse checks.
const streamPrefix = "ys2seq1_"
const receiptSchema = `
CREATE TABLE IF NOT EXISTS v2_received_ranges(
 replica TEXT NOT NULL,lo INTEGER NOT NULL CHECK(lo>0),hi INTEGER NOT NULL CHECK(hi>=lo),
 PRIMARY KEY(replica,lo)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS v2_issued(
 replica TEXT PRIMARY KEY, last INTEGER NOT NULL CHECK(last>0)) WITHOUT ROWID;
`

// Bind the complete normalized wire operation (including the sequence) to
// the ID. Older V2 clients still see an opaque, valid operation identifier.
func streamID(op Operation, n int64) (string, error) {
	op.ID = streamPrefix + strconv.FormatInt(n, 10)
	_, sum, err := digest(op)
	if err != nil {
		return "", err
	}
	return op.ID + "_" + base64.RawURLEncoding.EncodeToString(sum), nil
}

func sequence(op Operation) (int64, error) {
	suffix, ok := strings.CutPrefix(op.ID, streamPrefix)
	if !ok {
		return 0, nil
	}
	num, _, ok := strings.Cut(suffix, "_")
	n, err := strconv.ParseInt(num, 10, 64)
	if !ok || err != nil || n <= 0 || n >= 1<<62 {
		return 0, ErrReuse
	}
	id, err := streamID(op, n)
	if err != nil || op.ID != id {
		return 0, ErrReuse
	}
	return n, nil
}

// The caller holds the writer transaction or the apply savepoint. Insert
// only after a successful projection. Never jump over deferred operations.
func covered(tx *sql.Tx, replica string, n int64) (bool, error) {
	var hi int64
	err := tx.QueryRow("SELECT hi FROM v2_received_ranges WHERE replica=? AND lo<=? ORDER BY lo DESC LIMIT 1", replica, n).Scan(&hi)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return hi >= n, err
}

func recordSequence(tx *sql.Tx, replica string, n int64) error {
	lo, hi := n, n
	var a, b int64
	err := tx.QueryRow("SELECT lo,hi FROM v2_received_ranges WHERE replica=? AND lo<? ORDER BY lo DESC LIMIT 1", replica, n).Scan(&a, &b)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if b == n-1 && a > 0 {
		lo = a
	}
	err = tx.QueryRow("SELECT hi FROM v2_received_ranges WHERE replica=? AND lo=?", replica, n+1).Scan(&hi)
	if err == nil {
		if _, err = tx.Exec("DELETE FROM v2_received_ranges WHERE replica=? AND lo=?", replica, n+1); err != nil {
			return err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	_, err = tx.Exec("INSERT INTO v2_received_ranges VALUES(?,?,?) ON CONFLICT(replica,lo) DO UPDATE SET hi=excluded.hi", replica, lo, hi)
	return err
}

// Only retire acknowledged local responses. Inbound legacy IDs have no
// sequence and remain replay evidence for old remote streams.
const oldLocal = `local=1 AND id NOT GLOB 'ys2seq1_*' AND NOT EXISTS(
 SELECT 1 FROM v2_outbox o WHERE o.id=v2_receipts.id)`

func pruneLegacy(tx *sql.Tx) error {
	_, err := tx.Exec(`DELETE FROM v2_receipts WHERE rowid IN (
 SELECT rowid FROM v2_receipts WHERE ` + oldLocal + ` ORDER BY rowid DESC LIMIT -1 OFFSET 256)`)
	return err
}

// A verified acknowledgement deletes only the exact queued bytes.
func retireSent(tx *sql.Tx, op Operation) error {
	n, err := sequence(op)
	if err != nil {
		return err
	}
	if n == 0 {
		return pruneLegacy(tx)
	}
	_, err = tx.Exec("DELETE FROM v2_receipts WHERE id=? AND local=1 AND NOT EXISTS(SELECT 1 FROM v2_outbox WHERE id=?)", op.ID, op.ID)
	return err
}
