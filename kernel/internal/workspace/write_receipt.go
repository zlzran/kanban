package workspace

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Settings and inline references return only an acknowledgement. Keep the
// request fingerprint with that acknowledgement, never a second settings copy.
type writeReceipt struct {
	id      string
	encoded string
	replay  bool
}

func beginReceipt(tx *sql.Tx, id string, args ...any) (writeReceipt, error) {
	if id == "" {
		return writeReceipt{}, nil
	} // pre-command clients cannot retry automatically
	if !validCommandID(id) {
		return writeReceipt{}, ErrConflict
	}
	payload, err := json.Marshal(args)
	if err != nil {
		return writeReceipt{}, err
	}
	receipt := writeReceipt{id: id, encoded: fmt.Sprintf(`{"applied":true,"request":"%x"}`, sha256.Sum256(payload))}
	var stored string
	err = tx.QueryRow("SELECT response_json FROM kernel_commands WHERE command_id=?", id).Scan(&stored)
	if errors.Is(err, sql.ErrNoRows) {
		return receipt, nil
	}
	if err != nil {
		return writeReceipt{}, err
	}
	if stored != receipt.encoded {
		return writeReceipt{}, ErrConflict
	}
	receipt.replay = true
	return receipt, nil
}

func (receipt writeReceipt) commit(tx *sql.Tx) (bool, error) {
	if receipt.id != "" {
		if _, err := tx.Exec("INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)", receipt.id, receipt.encoded, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}
