package workspace

import (
	"database/sql/driver"
	_ "embed"
	"encoding/json"
	"modernc.org/sqlite"
	"strings"
	"unicode"
)

//go:embed pinyin.txt
var phonetics string

var syllables = map[rune]string{}

func init() {
	for _, line := range strings.Split(phonetics, "\n") {
		if line == "" {
			break
		}
		key, group, _ := strings.Cut(line, " ")
		for _, ch := range group {
			syllables[ch] = key
		}
	}
	sqlite.MustRegisterDeterministicScalarFunction("ys_phonetic", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		title, _ := args[0].(string)
		return phoneticTitle(title), nil
	})
}
func phoneticTitle(title string) string {
	var full, initials strings.Builder
	for _, ch := range strings.ToLower(title) {
		if py := syllables[ch]; py != "" {
			full.WriteString(py)
			initials.WriteByte(py[0])
		} else if unicode.IsLetter(ch) || unicode.IsDigit(ch) {
			full.WriteRune(ch)
			initials.WriteRune(ch)
		}
	}
	return full.String() + " " + initials.String()
}

func searchTerms(s string) []string {
	var terms []string
	seen := make(map[string]bool)
	var word strings.Builder
	quoted := false
	flush := func() {
		if word.Len() > 0 {
			term := word.String()
			if !seen[term] {
				terms = append(terms, term)
				seen[term] = true
			}
			word.Reset()
		}
	}
	for _, ch := range strings.TrimSpace(s) {
		if ch == '"' {
			flush()
			quoted = !quoted
		} else if unicode.IsSpace(ch) && !quoted {
			flush()
		} else {
			word.WriteRune(ch)
		}
	}
	flush()
	return terms
}

func phoneticTerm(s string) bool {
	for _, ch := range strings.ToLower(s) {
		if !unicode.IsDigit(ch) && (ch < 'a' || ch > 'z') {
			return false
		}
	}
	return strings.IndexFunc(s, unicode.IsLetter) >= 0
}

func searchOrder(f SearchFilters, card bool) string {
	switch f.SortBy {
	case "created":
		return "created_at"
	case "due":
		if card {
			return "CASE WHEN due_at IS NULL OR due_at='' THEN '0' ELSE printf('1%016d',9999999999999999-CAST(julianday(due_at)*86400000 AS INTEGER)) END||updated_at"
		}
		return "'0'||updated_at"
	case "relevance":
		return "quality||updated_at"
	}
	return "updated_at"
}

func titleOrder(q string, card bool, indexed bool) (string, []any) {
	terms := searchTerms(q)
	if len(terms) == 0 {
		return "'0'", nil
	}
	phrase := strings.Join(terms, " ")
	quality := "CASE WHEN lower(title)=lower(?) THEN '6' WHEN instr(lower(title),lower(?))=1 THEN '5' WHEN instr(lower(title),lower(?))>0 THEN '4' "
	args := []any{phrase, phrase, phrase}
	if card {
		meta := metadataOnly
		if indexed {
			meta = localMetadata
		}
		quality += "WHEN " + meta + " THEN '3' "
		args = append(args, terms[0], terms[0])
		if phoneticTerm(terms[0]) {
			quality += "WHEN instr(ys_phonetic(c.title),lower(?))>0 THEN '2' "
			args = append(args, terms[0])
		}
	}
	return quality + "ELSE '1' END", args
}

func dateClause(f SearchFilters, card bool) (string, []any) {
	if f.DateFrom == "" && f.DateUntil == "" {
		return "", nil
	}
	key := map[string]string{"created": "created_at", "updated": "updated_at", "start": "available_at", "due": "due_at", "completed": "CASE WHEN status='done' THEN status_changed_at END"}[f.DateField]
	if key == "" || (!card && key != "created_at" && key != "updated_at") {
		return " AND 0", nil
	}
	var args []any
	where := ""
	for _, bound := range []struct{ op, value string }{{">=", f.DateFrom}, {"<", f.DateUntil}} {
		if bound.value != "" {
			where += " AND julianday(" + key + ")" + bound.op + "julianday(?)"
			args = append(args, bound.value)
		}
	}
	return where, args
}

func extraCardTerms(request SearchRequest) (string, []any) {
	f := request.Filters
	where, args := dateClause(f, true)
	switch f.CardScope {
	case "task":
		where += " AND c.card_type IN ('task','recurrence_rule')"
	case "note":
		where += " AND c.card_type='note'"
	}
	if f.KanbanId != "" {
		where += " AND c.board_id=?"
		args = append(args, f.KanbanId)
	}
	if f.FolderId != "" {
		where += " AND c.id IN (WITH RECURSIVE tree(id) AS (SELECT id FROM workspace_items WHERE parent_id=? UNION SELECT i.id FROM workspace_items i JOIN tree ON tree.id=i.parent_id) SELECT id FROM tree)"
		args = append(args, f.FolderId)
	}
	if f.NoteTag != "" {
		where += " AND c.id IN (SELECT note_id FROM note_documents,json_each(document_json,'$.blocks[0].props.noteFields.tags') WHERE value=?)"
		args = append(args, f.NoteTag)
	}
	for _, id := range f.TagIds {
		where += " AND c.id IN (WITH RECURSIVE branch(id) AS (SELECT id FROM tags WHERE id=? AND deleted_at IS NULL UNION SELECT t.id FROM tags t JOIN branch b ON b.id=t.parent_id WHERE t.deleted_at IS NULL) SELECT card_id FROM card_tags JOIN branch ON tag_id=branch.id)"
		args = append(args, id)
	}
	return where, args
}

const metadataIDs = `SELECT card_id FROM card_tags JOIN tags ON tag_id=tags.id WHERE deleted_at IS NULL AND instr(lower(title),lower(?))>0
 UNION SELECT d.note_id FROM note_documents d,json_tree(d.document_json,'$.blocks[0].props.noteFields') f WHERE f.type='text' AND instr(lower(f.value),lower(?))>0`
const metadataOnly = `c.id IN (` + metadataIDs + `)`

func metadataMatches(term string) (string, []any) {
	where := strings.TrimSuffix(metadataOnly, ")") + ` UNION SELECT note_id FROM note_blocks_fts WHERE `
	args := []any{term, term}
	if len([]rune(term)) >= 3 {
		where += "note_blocks_fts MATCH ?)"
		args = append(args, "\""+strings.ReplaceAll(term, "\"", "\"\"")+"\"")
	} else {
		where += "instr(lower(text_preview),lower(?))>0)"
		args = append(args, term)
	}
	if phoneticTerm(term) {
		where += " OR instr(ys_phonetic(c.title),lower(?))>0"
		args = append(args, term)
	}
	return where, args
}

// Resolve paths and block destinations only for visible hits, never the entire result set.
func (r *Repository) decorateSearch(page *SearchPage, terms []string) error {
	hits := map[string]*SearchResult{}
	ids := []any{}
	for i := range page.Results {
		hit := &page.Results[i]
		if hit.Type == "card" {
			hits[hit.ID] = hit
			ids = append(ids, hit.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	// Joining the recursive step directly to the mixed cards view can
	// materialize every occurrence. Parents are always stored items. Walk
	// their narrow metadata first and fetch effective titles only for them.
	items, err := itemMetadataTable(r.db)
	if err != nil {
		return err
	}
	rows, err := r.db.Query(`WITH RECURSIVE seeds AS MATERIALIZED (
 SELECT id,parent_id,board_id FROM cards WHERE id IN (`+sqlPlaceholders(len(ids))+`)),
 ancestors(id) AS (
 SELECT parent_id FROM seeds WHERE parent_id IS NOT NULL
 UNION SELECT i.parent_id FROM ancestors a CROSS JOIN `+items+` i ON i.id=a.id WHERE i.parent_id IS NOT NULL),
 parents AS MATERIALIZED (SELECT id,parent_id,title FROM cards WHERE id IN (SELECT id FROM ancestors)),
 paths(id,parent_id,label,trail,seen) AS (
 SELECT c.id,c.parent_id,coalesce(p.title||' / ','')||b.title,'',','||c.id||',' FROM seeds c JOIN boards b ON b.id=c.board_id LEFT JOIN projects p ON p.id=b.project_id
 UNION ALL SELECT paths.id,c.parent_id,paths.label,' / '||c.title||paths.trail,paths.seen||c.id||',' FROM paths JOIN parents c ON c.id=paths.parent_id WHERE instr(paths.seen,','||c.id||',')=0)
 SELECT id,label||trail FROM paths ORDER BY length(seen)`, ids...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, path string
		if err = rows.Scan(&id, &path); err != nil {
			return err
		}
		hits[id].LocationPath = path
	}
	if err = rows.Err(); err != nil || len(terms) == 0 {
		return err
	}
	clauses := []string{}
	query := "SELECT note_id,block_id,text_preview,block_name,memo,aliases_json FROM note_blocks WHERE note_id IN (" + sqlPlaceholders(len(ids)) + ") AND ("
	for _, term := range terms {
		clauses = append(clauses, "instr(lower(block_name||' '||aliases_json||' '||memo||' '||text_preview),lower(?))>0")
		ids = append(ids, term)
	}
	blocks, err := r.db.Query(query+strings.Join(clauses, " OR ")+") ORDER BY note_id,sort,block_id", ids...)
	if err != nil {
		return err
	}
	defer blocks.Close()
	for blocks.Next() {
		var id, bid, text, name, memo, aliases string
		if err = blocks.Scan(&id, &bid, &text, &name, &memo, &aliases); err != nil {
			return err
		}
		hit := hits[id]
		if len(hit.BlockIds) >= 20 {
			continue
		}
		// A block can match its metadata even when it also has unrelated text.
		fields := []string{text, name, memo}
		if aliases != "[]" {
			var names []string
			if json.Unmarshal([]byte(aliases), &names) == nil {
				fields = append(fields, names...)
			}
		}
		matched := ""
		for _, field := range fields {
			lower := strings.ToLower(field)
			for _, term := range terms {
				if strings.Contains(lower, strings.ToLower(term)) {
					matched = field
					break
				}
			}
			if matched != "" {
				break
			}
		}
		if matched == "" {
			continue
		}
		text = matched
		hit.BlockIds = append(hit.BlockIds, bid)
		hit.BlockExcerpts = append(hit.BlockExcerpts, text)
	}
	return blocks.Err()
}

type SearchFacet struct {
	Kind      string `json:"kind"`
	ID        string `json:"id"`
	Title     string `json:"title"`
	ProjectID string `json:"projectId"`
	BoardID   string `json:"boardId"`
}

// Read menu values independently of the text query, without transferring note documents.
func (r *Repository) searchFacets(f SearchFilters) (SearchPage, error) {
	page := emptySearchPage()
	where := ""
	args := []any{}
	if len(f.ProjectIDs) > 0 {
		where = " AND b.project_id IN (" + sqlPlaceholders(len(f.ProjectIDs)) + ")"
		args = stringsToAny(f.ProjectIDs)
	}
	if f.ProjectID != nil && *f.ProjectID != "" {
		where += " AND b.project_id=?"
		args = append(args, *f.ProjectID)
	}
	states := uniqueAllowed(f.Lifecycles, []string{"active", "archived", "deleted"})
	if len(states) == 0 {
		states = []string{"active"}
	}
	args = append(args, stringsToAny(states)...)
	rows, err := r.db.Query(`WITH RECURSIVE tree(id,board_id,project_id,lifecycle) AS (
 SELECT i.id,b.id,p.id,CASE
 WHEN p.deleted_at IS NOT NULL OR b.deleted_at IS NOT NULL OR b.status='deleted' OR i.lifecycle_status='deleted' OR i.deleted_at IS NOT NULL OR i.status='deleted' THEN 'deleted'
 WHEN p.archived_at IS NOT NULL OR b.status='archived' OR i.lifecycle_status='archived' OR i.note_archived_at IS NOT NULL THEN 'archived' ELSE 'active' END
 FROM workspace_items i JOIN boards b ON b.id=i.board_id JOIN projects p ON p.id=b.project_id
 WHERE i.parent_id IS NULL AND i.card_type IN ('directory','note')`+where+`
 UNION ALL SELECT i.id,v.board_id,v.project_id,CASE
 WHEN v.lifecycle='deleted' OR i.lifecycle_status='deleted' OR i.deleted_at IS NOT NULL OR i.status='deleted' THEN 'deleted'
 WHEN v.lifecycle='archived' OR i.lifecycle_status='archived' OR i.note_archived_at IS NOT NULL THEN 'archived' ELSE 'active' END
 FROM tree v JOIN workspace_items i ON i.parent_id=v.id AND v.board_id=i.board_id
 WHERE i.card_type IN ('directory','note')),
 visible AS (SELECT * FROM tree WHERE lifecycle IN (`+sqlPlaceholders(len(states))+`))
 SELECT DISTINCT 'board',b.id,b.title,v.project_id,b.id FROM visible v JOIN boards b ON b.id=v.board_id
 UNION ALL SELECT 'directory',d.id,d.title,v.project_id,v.board_id FROM visible v JOIN directories d ON d.id=v.id
 UNION ALL SELECT DISTINCT 'tag',t.value,t.value,'','' FROM visible v JOIN note_documents n ON n.note_id=v.id,json_each(n.document_json,'$.blocks[0].props.noteFields.tags') t WHERE t.type='text'
 ORDER BY 3,2`, args...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		var entry SearchFacet
		if err = rows.Scan(&entry.Kind, &entry.ID, &entry.Title, &entry.ProjectID, &entry.BoardID); err != nil {
			return page, err
		}
		page.Facets = append(page.Facets, entry)
	}
	return page, rows.Err()
}
