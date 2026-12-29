package workspace

import (
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"golang.org/x/crypto/scrypt"
	"yishankanban/kernel/internal/syncv2"
)

// Passwords are supplied locally on each device. They never enter the operation.
// Concurrent policy changes require an explicit decision against the current head.
func (s *SyncStage) PrivacyStore(currentPassword, nextPassword string) *syncv2.Store {
	return s.privacyStore(currentPassword, nextPassword, nil)
}
func (s *SyncStage) privacyStore(currentPassword, nextPassword string, unlocked func(privacyPolicy) bool) *syncv2.Store {
	return s.Store.WithPrivacyCheck(func(tx *sql.Tx, op syncv2.Operation) error {
		if op.Target.Key != privacyKey {
			return syncv2.ErrInvalid
		}
		var patch struct {
			Previous string
			Value    json.RawMessage
		}
		if json.Unmarshal(op.Fields["policy"], &patch) != nil {
			return syncv2.ErrInvalid
		}
		next, err := decodePolicy(patch.Value)
		if err != nil {
			return err
		}
		current, err := readPolicy(tx)
		if err != nil {
			return err
		}
		var head string
		err = tx.QueryRow("SELECT op FROM v2_fields WHERE kind='privacy' AND entity=? AND field='policy'", privacyKey).Scan(&head)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if head != patch.Previous {
			return syncv2.ErrStale
		}
		if unlocked != nil {
			var busy bool
			if err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM v2_local_policy)").Scan(&busy); err != nil || busy {
				return ErrConflict
			}
			if unlocked(current) {
				current = privacyPolicy{}
			}
		}
		for _, pair := range []struct {
			p        privacyPolicy
			password string
		}{{current, currentPassword}, {next, nextPassword}} {
			if pair.p.Version == 0 {
				continue
			}
			if pair.password == "" {
				return ErrInvalidAppState
			}
			salt, _ := base64.StdEncoding.DecodeString(pair.p.Salt)
			hash, _ := base64.StdEncoding.DecodeString(pair.p.Hash)
			key, err := scrypt.Key([]byte(pair.password), salt, 16384, 8, 1, 32)
			if err != nil || subtle.ConstantTimeCompare(key, hash) != 1 {
				return ErrInvalidAppState
			}
		}
		return nil
	})
}

// The isolated stage keeps verified bytes separate from the operation log.
func (s *SyncStage) AcceptImage(name string, data []byte) error {
	if !ValidSyncImage(name, data) {
		return syncv2.ErrInvalid
	}
	_, err := s.db.Exec("INSERT OR REPLACE INTO v2_images(name,data) VALUES(?,?)", name, data)
	return err
}
func (s *SyncStage) MissingImages() ([]string, error) {
	names, err := (&Repository{db: s.db}).BootstrapImages()
	if err != nil {
		return nil, err
	}
	missing := []string{}
	for _, name := range names {
		var data []byte
		err = s.db.QueryRow("SELECT data FROM v2_images WHERE name=?", name).Scan(&data)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if !ValidSyncImage(name, data) {
			missing = append(missing, name)
		}
	}
	return missing, nil
}
