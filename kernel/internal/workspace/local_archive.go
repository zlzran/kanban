package workspace

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

const archiveLimit int64 = 2 << 30

var invalidArchive = errors.New("invalid workspace archive")
var archiveID = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")

func checkArchiveMetadata(dir, id string) error {
	p := filepath.Join(dir, "workspace.json")
	info, e := os.Lstat(p)
	if e != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
		return invalidArchive
	}
	b, e := os.ReadFile(p)
	var m struct {
		Version                                   int
		ID, SyncID, Name, CreatedAt, LastOpenedAt string
	}
	if e != nil || json.Unmarshal(b, &m) != nil || m.Version != 1 || !archiveID.MatchString(id) || (m.ID != id && m.SyncID != id) || m.Name == "" || m.CreatedAt == "" || m.LastOpenedAt == "" {
		return invalidArchive
	}
	return nil
}

func ExportLocalArchive(file, dest string) error {
	dir := filepath.Dir(file)
	r, e := OpenReadOnly(file)
	if e != nil {
		return e
	}
	defer r.Close()
	identity, e := r.SyncIdentity()
	if e != nil || filepath.Base(file) != "data.sqlite" || filepath.Base(dir) != identity.WorkspaceID || checkArchiveMetadata(dir, identity.WorkspaceID) != nil {
		return invalidArchive
	}
	tmp, e := os.MkdirTemp("", "backup-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(tmp)
	db := filepath.Join(tmp, "data.sqlite")
	if _, e = r.db.Exec("VACUUM INTO ?", db); e != nil {
		return e
	}
	out, e := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if e != nil {
		return e
	}
	ok := false
	defer func() {
		out.Close()
		if !ok {
			os.Remove(dest)
		}
	}()
	z := zip.NewWriter(out)
	left := archiveLimit
	add := func(p, name string) error {
		info, e := os.Lstat(p)
		if e != nil || !info.Mode().IsRegular() || info.Size() > left {
			return invalidArchive
		}
		f, e := os.Open(p)
		if e != nil {
			return e
		}
		defer f.Close()
		w, e := z.Create("Workspace/" + name)
		if e != nil {
			return e
		}
		n, e := io.Copy(w, io.LimitReader(f, left+1))
		if e != nil || n != info.Size() {
			return invalidArchive
		}
		left -= n
		return nil
	}
	if e = add(db, "data.sqlite"); e != nil {
		return e
	}
	if e = add(filepath.Join(dir, "workspace.json"), "workspace.json"); e != nil {
		return e
	}
	for _, key := range []string{"assets", "thumbnails"} {
		root := filepath.Join(dir, key)
		if _, e = os.Lstat(root); os.IsNotExist(e) {
			continue
		}
		e = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				return nil
			}
			rel, err := filepath.Rel(dir, p)
			if err != nil {
				return err
			}
			return add(p, filepath.ToSlash(rel))
		})
		if e != nil {
			return e
		}
	}
	if e = z.Close(); e != nil {
		return e
	}
	if e = out.Close(); e != nil {
		return e
	}
	if e = verifyExportArchive(dest); e != nil {
		return e
	}
	ok = true
	return nil
}

// Read each entry through EOF so archive/zip verifies the checksum before sharing.
func verifyExportArchive(file string) error {
	z, err := zip.OpenReader(file)
	if err != nil {
		return err
	}
	defer z.Close()
	if len(z.File) < 2 || z.File[0].Name != "Workspace/data.sqlite" || z.File[1].Name != "Workspace/workspace.json" {
		return invalidArchive
	}
	left := archiveLimit
	for _, entry := range z.File {
		reader, err := entry.Open()
		if err != nil {
			return err
		}
		n, readErr := io.Copy(io.Discard, io.LimitReader(reader, left+1))
		closeErr := reader.Close()
		if readErr != nil || closeErr != nil || n > left || uint64(n) != entry.UncompressedSize64 {
			return invalidArchive
		}
		left -= n
	}
	return nil
}

// The caller supplies a new staging directory. Never unpack over an existing workspace.
func ExtractLocalArchive(file, dir string) (string, error) {
	z, e := zip.OpenReader(file)
	if e != nil {
		return "", e
	}
	defer z.Close()
	if e = os.Mkdir(dir, 0700); e != nil {
		return "", e
	}
	ok := false
	defer func() {
		if !ok {
			os.RemoveAll(dir)
		}
	}()
	left := archiveLimit
	root := ""
	for _, entry := range z.File {
		name := entry.Name
		if !fs.ValidPath(name) || strings.Contains(name, "\\") || !entry.Mode().IsRegular() || entry.UncompressedSize64 > uint64(left) {
			return "", invalidArchive
		}
		prefix, key, found := strings.Cut(name, "/")
		if !found || prefix == "." || root != "" && prefix != root {
			return "", invalidArchive
		}
		root = prefix
		if key != "data.sqlite" && key != "workspace.json" && !strings.HasPrefix(key, "assets/") && !strings.HasPrefix(key, "thumbnails/") {
			return "", invalidArchive
		}
		target := path.Join(dir, key)
		if e = os.MkdirAll(path.Dir(target), 0700); e != nil {
			return "", e
		}
		src, e := entry.Open()
		if e != nil {
			return "", e
		}
		dst, e := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			src.Close()
			return "", e
		}
		n, e := io.Copy(dst, io.LimitReader(src, left+1))
		src.Close()
		closeErr := dst.Close()
		if e != nil || closeErr != nil || n > left {
			return "", invalidArchive
		}
		left -= n
	}
	db := filepath.Join(dir, "data.sqlite")
	r, e := OpenReadOnly(db)
	if e != nil {
		return "", e
	}
	var check string
	id, e := r.SyncIdentity()
	valid := e == nil && checkArchiveMetadata(dir, id.WorkspaceID) == nil && r.db.QueryRow("PRAGMA quick_check").Scan(&check) == nil && check == "ok"
	r.Close()
	if !valid {
		return "", invalidArchive
	}
	staged, e := OpenReadWrite(db)
	if e != nil {
		return "", e
	}
	defer staged.Close()
	tx, e := staged.db.Begin()
	if e != nil {
		return "", e
	}
	defer tx.Rollback()
	if id.V2Generation != "" {
		e = resetV2Peer(tx)
	} else {
		_, e = tx.Exec("UPDATE metadata SET value=? WHERE key='replica_id'", strings.ReplaceAll(uuid.NewString(), "-", ""))
	}
	if e != nil {
		return "", e
	}
	if e = tx.Commit(); e != nil {
		return "", e
	}
	ok = true
	return id.WorkspaceID, nil
}

// ForkLocalArchive only runs on a private, extracted staging database. Keep
// business rows and field winners, but never replay another replica's queue.
func ForkLocalArchive(file, source, name string) (string, error) {
	if !archiveID.MatchString(source) || strings.TrimSpace(name) == "" {
		return "", invalidArchive
	}
	r, err := OpenReadWrite(file)
	if err != nil {
		return "", err
	}
	defer r.Close()
	var check string
	id, err := r.SyncIdentity()
	if err != nil || id.WorkspaceID != source || r.db.QueryRow("PRAGMA quick_check").Scan(&check) != nil || check != "ok" {
		return "", invalidArchive
	}
	tx, err := r.db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	newID := uuid.NewString()
	replica := strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err = tx.Exec(`DELETE FROM sync_outbox; DELETE FROM sync_inbox; DELETE FROM sync_conflicts;
	DELETE FROM sync_field_revisions;
	DELETE FROM metadata WHERE key IN ('sync_provider','sync_pull_cursor','sync_baseline_complete','sync_baseline_cursor','sync_checkpoint_build','sync_runtime_error','sync_last_checked_at','sync_bootstrap_adopted','sync_checkpoint_published_at')`); err != nil {
		return "", err
	}
	values := map[string]string{"workspace_sync_id": newID, "workspace_id": newID, "workspace_name": name, "backup_source_id": source, "replica_id": replica}
	if id.V2Generation != "" {
		prefix := "copy-"
		if strings.HasPrefix(id.V2Generation, "slots2-log1-") {
			prefix = "slots2-log1-copy-"
		} else if strings.HasPrefix(id.V2Generation, "slots2-") {
			prefix = "slots2-copy-"
		} else if strings.HasPrefix(id.V2Generation, "slots1-") {
			prefix = "slots1-copy-"
		}
		values["sync_v2_generation"] = prefix + newID
		if _, err = tx.Exec(`DELETE FROM v2_inbox; DELETE FROM v2_outbox; DELETE FROM v2_issued;
		DELETE FROM v2_received_ranges; DELETE FROM v2_receipts; UPDATE v2_progress SET cursor=''`); err != nil {
			return "", err
		}
		if _, err = tx.Exec("UPDATE v2_identity SET workspace=?,device=?,replica=? WHERE singleton=1", newID, uuid.NewString(), replica); err != nil {
			return "", err
		}
	}
	for k, v := range values {
		if _, err = tx.Exec("INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)", k, v); err != nil {
			return "", err
		}
	}
	if err = tx.Commit(); err != nil {
		return "", err
	}
	return newID, nil
}
