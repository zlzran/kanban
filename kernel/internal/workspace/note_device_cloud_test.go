//go:build notecloud && !s5probe

package workspace

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
	"yishankanban/kernel/internal/syncv2"
)

// Only the isolated cloud harness supplies these short-lived per-object URLs.
func TestMain(m *testing.M) {
	flag.Set("test.run", "^TestNoteCloudDevice$")
	flag.Set("test.v", "true")
	os.Exit(m.Run())
}
func TestNoteCloudDevice(t *testing.T) {
	dir := os.Getenv("NOTE_CLOUD_DIR")
	me, peer := "mac", "ios"
	if runtime.GOOS == "ios" {
		dir = filepath.Join(os.Getenv("HOME"), "Documents")
		me, peer = peer, me
	}
	if dir == "" {
		t.Fatal("missing probe directory")
	}
	path := filepath.Join(dir, me+".links")
	raw, e := os.ReadFile(path)
	var urls map[string]string
	if e != nil || json.Unmarshal(raw, &urls) != nil {
		t.Fatal("missing test links")
	}
	defer os.Remove(path)
	transport := &http.Transport{DisableKeepAlives: true}
	client := http.Client{Transport: transport, Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	transfer := func(key string, body []byte) []byte {
		method := "GET"
		if body != nil {
			method = "PUT"
		}
		link := urls[method+key]
		if !strings.HasPrefix(link, "https://") {
			t.Fatal("missing object", method, key)
		}
		for attempt := 0; attempt < 35; attempt++ {
			req, err := http.NewRequest(method, link, bytes.NewReader(body))
			if err != nil {
				t.Fatal("invalid test link")
			}
			iface := "unknown"
			trace := &httptrace.ClientTrace{GotConn: func(info httptrace.GotConnInfo) {
				addr, ok := info.Conn.LocalAddr().(*net.TCPAddr)
				if !ok {
					return
				}
				interfaces, _ := net.Interfaces()
				for _, i := range interfaces {
					addrs, _ := i.Addrs()
					for _, v := range addrs {
						ip, _, _ := net.ParseCIDR(v.String())
						if ip.Equal(addr.IP) {
							iface = i.Name
							return
						}
					}
				}
			}}
			res, err := client.Do(req.WithContext(httptrace.WithClientTrace(req.Context(), trace)))
			if err != nil {
				if attempt > 3 {
					if u, ok := err.(*url.Error); ok {
						t.Log("connection error", u.Err)
					}
					t.Fatal("network failure", key)
				}
				time.Sleep(time.Second)
				continue
			}
			data, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
			res.Body.Close()
			if res.StatusCode == 200 && err == nil {
				t.Log(method, key, iface)
				return data
			}
			if res.StatusCode != 404 && res.StatusCode < 500 {
				t.Fatal(key, res.StatusCode)
			}
			time.Sleep(700 * time.Millisecond)
		}
		t.Fatal("timeout", key)
		return nil
	}
	dbPath := filepath.Join(t.TempDir(), "note.sqlite")
	s, err := CreateSyncStage(dbPath, stageWorkspace, me)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { s.Close() }()
	r := &Repository{db: s.db, writable: true}
	if err := r.ensureKernelSchema(""); err != nil {
		t.Fatal(err)
	}
	reopen := func() {
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		next, err := OpenSyncStage(dbPath, me)
		if err != nil {
			t.Fatal(err)
		}
		s = next
		r = &Repository{db: s.db, writable: true}
	}
	send := func(key string, replay bool) {
		ops := pendingV2(t, s)
		if len(ops) == 0 {
			t.Fatal("empty batch")
		}
		data, err := json.Marshal(ops)
		if err != nil {
			t.Fatal(err)
		}
		if replay {
			// Disable only this test request. Do not touch the device network.
			offline := http.Client{Transport: &http.Transport{DialContext: func(context.Context, string, string) (net.Conn, error) { return nil, syscall.ENETUNREACH }}}
			req, err := http.NewRequest("PUT", urls["PUT"+key], bytes.NewReader(data))
			if err != nil {
				t.Fatal("invalid URL")
			}
			if _, err = offline.Do(req); !errors.Is(err, syscall.ENETUNREACH) {
				t.Fatal("fault injection failed")
			}
			reopen()
			stored, err := r.LoadNoteDocument("n")
			if err != nil || !strings.Contains(stored.PlainTextProjection, "shared-"+me) {
				t.Fatal("lost offline body")
			}
			recovered, err := json.Marshal(pendingV2(t, s))
			if err != nil || !bytes.Equal(data, recovered) {
				t.Fatal("lost offline queue")
			}
			t.Log("offline save and reopen verified")
		}
		transfer(key, data)
		if replay {
			// Lose the upload receipt, reconnect and retry the exact queued operations.
			transport.CloseIdleConnections()
			reopen()
			retry, err := json.Marshal(pendingV2(t, s))
			if err != nil || !bytes.Equal(data, retry) {
				t.Fatal("pending changed")
			}
			transfer(key, retry)
		}
		for _, op := range ops {
			if err := s.Ack(op); err != nil {
				t.Fatal(err)
			}
		}
	}
	receive := func(key string) {
		var ops []syncv2.Operation
		if json.Unmarshal(transfer(key, nil), &ops) != nil || len(ops) == 0 {
			t.Fatal("invalid batch")
		}
		for range 2 {
			for _, op := range ops {
				if _, err := s.Receive(op); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	edit := func(who string) {
		d, err := r.LoadNoteDocument("n")
		if err != nil {
			t.Fatal(err)
		}
		var blocks []any
		for _, id := range []string{"mac", "ios", "shared", "todo"} {
			kind := "paragraph"
			if id == "todo" {
				kind = "task_list_item"
			}
			content := []any{}
			if who != "" && (id == who || id == "shared" || id == "todo") {
				content = append(content, map[string]any{"type": "text", "text": id + "-" + who})
			}
			blocks = append(blocks, map[string]any{"id": id, "type": kind, "content": content})
		}
		d.Document = map[string]any{"version": float64(1), "documentId": "n", "blocks": blocks}
		if _, err = r.SaveNoteDocument("note-edit-device-"+who, "n", d.Revision, d.Document, NoteChanges{ReconcileTodos: true}); err != nil {
			t.Fatal(err)
		}
	}
	var start int64
	if me == "mac" {
		change(t, s, "board", "board", "b", `{"title":"Board"}`, 0)
		change(t, s, "note", "card", "n", `{"title":"Note","type":{"kind":"note"},"position":{"board":"b","parent":"","order":2}}`, 0)
		change(t, s, "doc", "note_document", "n", `{"format":"blocks_v1"}`, 0)
		edit("")
		send("seed", false)
		transfer("ready", nil)
		start = time.Now().Add(3 * time.Second).UnixMilli()
		data, _ := json.Marshal(start)
		transfer("start", data)
	} else {
		receive("seed")
		transfer("ready", []byte("ready"))
		if json.Unmarshal(transfer("start", nil), &start) != nil {
			t.Fatal("no start")
		}
	}
	time.Sleep(time.Until(time.UnixMilli(start)))
	t.Log("save", time.Now().UnixMilli())
	edit(me)
	send(me, true)
	receive(peer)
	assertV2(t, s, "select count(*) from cards where source_note_id='n'", 1)
	assertV2(t, s, "select count(*) from cards c join note_documents d on d.note_id=c.source_note_id,json_each(d.document_json,'$.blocks') j where json_extract(j.value,'$.props.boundTaskId')=c.id and json_extract(j.value,'$.id')=c.source_note_block_id and json_extract(j.value,'$.content[0].text')=c.title", 1)
	assertV2(t, s, "select exists(select 1 from note_documents where note_id='n' and document_json like '%shared-"+me+"%' union all select 1 from note_versions where note_id='n' and kind='protection' and document_json like '%shared-"+me+"%')", 1)
	d, err := r.LoadNoteDocument("n")
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(d.Document)
	if err != nil || !bytes.Contains(data, []byte("mac-mac")) || !bytes.Contains(data, []byte("ios-ios")) {
		t.Fatal("independent edit missing")
	}
	transfer(me+"Result", data)
	if !bytes.Equal(transfer(peer+"Result", nil), data) {
		t.Fatal("documents diverged")
	}
	if len(pendingV2(t, s)) != 0 {
		t.Fatal("pending edits")
	}
	t.Log("one task, both edits, protection and convergence verified")
}
