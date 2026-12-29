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
		Version                           int
		ID, Name, CreatedAt, LastOpenedAt string
	}
	if e != nil || json.Unmarshal(b, &m) != nil || m.Version != 1 || !archiveID.MatchString(id) || m.ID != id || m.Name == "" || m.CreatedAt == "" || m.LastOpenedAt == "" {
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
	ok = true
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
