package workspace

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"reflect"
	"sort"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/google/uuid"
)

const noteBlockDocumentVersion = 1

var validNoteBlockTypes = map[string]bool{
	"paragraph": true, "heading": true, "bullet_list": true, "ordered_list": true,
	"task_list": true, "list_item": true, "bullet_list_item": true, "ordered_list_item": true,
	"task_list_item": true, "blockquote": true, "code_block": true, "image": true,
	"divider": true, "table": true, "table_row": true, "table_cell": true,
	"table_header": true, "details": true, "details_summary": true, "details_content": true,
	"math_block": true, "block_embed": true,
}

type syncedNoteBlockRow struct {
	ID       string
	ParentID *string
	Sort     float64
	Block    map[string]any
}

func flattenSyncedNoteDocument(noteID string, document map[string]any) ([]syncedNoteBlockRow, error) {
	version, versionOK := numberValue(document["version"])
	documentID, idOK := document["documentId"].(string)
	blocks, blocksOK := document["blocks"].([]any)
	if !versionOK || int(version) != noteBlockDocumentVersion || !idOK || documentID != noteID || !blocksOK {
		return nil, ErrInvalidTaskCard
	}
	rows := []syncedNoteBlockRow{}
	ids := map[string]bool{}
	var visit func([]any, *string, int) error
	visit = func(items []any, parentID *string, depth int) error {
		if depth > 128 || len(rows)+len(items) > 100000 {
			return ErrInvalidTaskCard
		}
		for index, raw := range items {
			block, ok := raw.(map[string]any)
			if !ok {
				return ErrInvalidTaskCard
			}
			id, _ := block["id"].(string)
			if !validSyncedNoteBlock(id, block) || ids[id] || len(ids) >= 100000 {
				return ErrInvalidTaskCard
			}
			ids[id] = true
			content, _ := block["content"].([]any)
			for _, rawInline := range content {
				inline, _ := rawInline.(map[string]any)
				if inline["type"] == "image" {
					key, _ := inline["id"].(string)
					if ids[key] || len(ids) >= 100000 {
						return ErrInvalidTaskCard
					}
					ids[key] = true
				}
			}
			own := cloneJSONMap(block)
			delete(own, "children")
			rows = append(rows, syncedNoteBlockRow{ID: id, ParentID: parentID, Sort: float64(index), Block: own})
			if nested, exists := block["children"]; exists {
				children, ok := nested.([]any)
				if !ok {
					return ErrInvalidTaskCard
				}
				parent := id
				if err := visit(children, &parent, depth+1); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := visit(blocks, nil, 0); err != nil {
		return nil, err
	}
	return rows, nil
}

// Field history is bounded and cannot be opened as a full note. Preserve the
// outgoing document once per remote batch when existing blocks are replaced
// or removed. Pure additions and identical replays don't need a snapshot.
func protectBeforeSync(tx *sql.Tx, noteID, raw string, prior map[string]any, next []syncedNoteBlockRow) error {
	existing, err := flattenSyncedNoteDocument(noteID, prior)
	if err == nil {
		byID := make(map[string]map[string]any, len(next))
		for _, row := range next {
			byID[row.ID] = row.Block
		}
		changed := false
		for _, row := range existing {
			if !reflect.DeepEqual(byID[row.ID], row.Block) {
				changed = true
				break
			}
		}
		if !changed {
			return nil
		}
	}
	var markdown string
	if err := tx.QueryRow("SELECT markdown_projection FROM note_documents WHERE note_id=?", noteID).Scan(&markdown); err != nil {
		return err
	}
	// Same content key and manifest as the desktop sync path.
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte("blocks_v1\x00"+raw+"\x00"+markdown)))
	_, err = tx.Exec(`INSERT INTO note_versions(id,note_id,format,schema_version,document_json,markdown,plain_text,
        source_revision,kind,name,pinned,content_hash,asset_manifest_json,created_at)
        SELECT ?,note_id,format,schema_version,document_json,markdown_projection,plain_text_projection,
        revision,'protection','Before sync',1,?,?,? FROM note_documents WHERE note_id=? AND format='blocks_v1'
        AND NOT EXISTS (SELECT 1 FROM note_versions WHERE note_id=? AND kind='protection' AND content_hash=?)`,
		uuid.NewString(), hash, noteVersionAssets(raw, markdown), time.Now().UTC().Format(time.RFC3339Nano), noteID, noteID, hash)
	return err
}

func rebuildSyncedNote(tx *sql.Tx, noteID, changedAt string) error {
	rows, err := tx.Query(`SELECT block_id,parent_block_id,sort,block_json FROM note_block_sync
		WHERE note_id=? AND deleted_at IS NULL ORDER BY parent_block_id,sort,block_id`, noteID)
	if err != nil {
		return err
	}
	values := []syncedNoteBlockRow{}
	for rows.Next() {
		var row syncedNoteBlockRow
		var parent sql.NullString
		var raw string
		if err = rows.Scan(&row.ID, &parent, &row.Sort, &raw); err != nil {
			rows.Close()
			return err
		}
		if json.Unmarshal([]byte(raw), &row.Block) != nil || !validSyncedNoteBlock(row.ID, row.Block) {
			rows.Close()
			return ErrInvalidTaskCard
		}
		delete(row.Block, "children")
		row.Block["id"] = row.ID
		if parent.Valid {
			value := parent.String
			row.ParentID = &value
		}
		values = append(values, row)
	}
	if err = rows.Close(); err != nil {
		return err
	}
	document, err := buildSyncedNoteDocument(noteID, values)
	if err != nil {
		return err
	}
	markdown, plain := projectSyncedNoteDocument(document)
	var old sql.NullString
	if err = tx.QueryRow("SELECT document_json FROM note_documents WHERE note_id=?", noteID).Scan(&old); err != nil {
		return err
	}
	if old.Valid && old.String != "" {
		var prior map[string]any
		if json.Unmarshal([]byte(old.String), &prior) != nil {
			return ErrInvalidTaskCard
		}
		if err = protectBeforeSync(tx, noteID, old.String, prior, values); err != nil {
			return err
		}
		if err = carryNoteExtensions(prior, document); err != nil {
			return err
		}
	}
	documentJSON, err := json.Marshal(document)
	if err != nil {
		return err
	}
	result, err := tx.Exec(`UPDATE note_documents SET document_json=?,markdown_projection=?,plain_text_projection=?,
		revision=revision+1,updated_at=MAX(updated_at,?),record_version=record_version+1 WHERE note_id=?`,
		string(documentJSON), markdown, plain, changedAt, noteID)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return errSyncDependency
	}
	return rebuildSyncedNoteIndexes(tx, noteID, document, markdown, changedAt)
}

func recordNoteBlockConflictVersions(tx *sql.Tx, blockID string, remote map[string]any, remoteDevice, createdAt string) error {
	var noteID, blockType, blockJSON string
	var parentID, sourceDevice sql.NullString
	var sortValue float64
	if err := tx.QueryRow(`SELECT note_id,parent_block_id,block_type,sort,block_json,last_modified_device_id
		FROM note_block_sync WHERE block_id=?`, blockID).Scan(&noteID, &parentID, &blockType, &sortValue, &blockJSON, &sourceDevice); err == nil {
		if _, err := tx.Exec(`INSERT INTO note_block_versions(id,block_id,note_id,parent_block_id,block_type,sort,block_json,
			source_device_id,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`, uuid.NewString(), blockID, noteID,
			nullableStringValue(nullableString(parentID)), blockType, sortValue, blockJSON,
			nullableStringValue(nullableString(sourceDevice)), "concurrent_local", createdAt); err != nil {
			return err
		}
	} else if err != sql.ErrNoRows {
		return err
	}
	remoteNoteID, noteOK := remote["noteId"].(string)
	remoteType, typeOK := remote["blockType"].(string)
	remoteBlock, blockOK := remote["block"].(map[string]any)
	if noteOK && typeOK && blockOK && validSyncedNoteBlock(blockID, remoteBlock) {
		parent, _ := remote["parentBlockId"].(string)
		sortNumber, _ := numberValue(remote["sort"])
		encoded, _ := json.Marshal(remoteBlock)
		_, err := tx.Exec(`INSERT INTO note_block_versions(id,block_id,note_id,parent_block_id,block_type,sort,block_json,
			source_device_id,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`, uuid.NewString(), blockID, remoteNoteID,
			nullableText(parent), remoteType, sortNumber, string(encoded), nullableText(remoteDevice), "concurrent_remote", createdAt)
		return err
	}
	return nil
}

func buildSyncedNoteDocument(noteID string, rows []syncedNoteBlockRow) (map[string]any, error) {
	values := map[string]syncedNoteBlockRow{}
	order := []string{}
	for _, row := range rows {
		if row.ID == "" || len(row.ID) > 200 || values[row.ID].ID != "" {
			return nil, ErrInvalidTaskCard
		}
		values[row.ID] = row
		order = append(order, row.ID)
	}
	children := map[string][]string{}
	for id, row := range values {
		parent := ""
		if row.ParentID != nil && *row.ParentID != id {
			if _, exists := values[*row.ParentID]; exists {
				parent = *row.ParentID
			}
		}
		children[parent] = append(children[parent], id)
	}
	for parent := range children {
		sort.Slice(children[parent], func(left, right int) bool {
			a, b := values[children[parent][left]], values[children[parent][right]]
			if a.Sort != b.Sort {
				return a.Sort < b.Sort
			}
			return a.ID < b.ID
		})
	}
	emitted, visiting := map[string]bool{}, map[string]bool{}
	var build func(string) map[string]any
	build = func(id string) map[string]any {
		if emitted[id] || visiting[id] {
			return nil
		}
		row, exists := values[id]
		if !exists {
			return nil
		}
		visiting[id] = true
		nested := []any{}
		for _, childID := range children[id] {
			if child := build(childID); child != nil {
				nested = append(nested, child)
			}
		}
		delete(visiting, id)
		emitted[id] = true
		block := cloneJSONMap(row.Block)
		block["id"] = id
		delete(block, "children")
		if len(nested) > 0 {
			block["children"] = nested
		}
		return block
	}
	blocks := []any{}
	for _, id := range children[""] {
		if block := build(id); block != nil {
			blocks = append(blocks, block)
		}
	}
	for _, id := range order {
		if block := build(id); block != nil {
			blocks = append(blocks, block)
		}
	}
	return map[string]any{"version": noteBlockDocumentVersion, "documentId": noteID, "blocks": blocks}, nil
}

func rebuildSyncedNoteIndexes(tx *sql.Tx, noteID string, document map[string]any, markdown, changedAt string) error {
	if _, err := tx.Exec(`DELETE FROM entity_references WHERE source_note_id=?`, noteID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM note_blocks WHERE note_id=?`, noteID); err != nil {
		return err
	}
	insertBlock, err := tx.Prepare(`INSERT INTO note_blocks(block_id,note_id,parent_block_id,block_type,sort,text_preview,updated_at,block_name,aliases_json,memo)
		VALUES(?,?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer insertBlock.Close()
	indexBlock := func(block map[string]any, parent *string, sort int, preview string) error {
		meta, _ := block["metadata"].(map[string]any)
		name, _ := meta["name"].(string)
		memo, _ := meta["memo"].(string)
		aliases := meta["aliases"]
		if aliases == nil {
			aliases = []string{}
		}
		encoded, err := json.Marshal(aliases)
		if err != nil {
			return err
		}
		_, err = insertBlock.Exec(block["id"], noteID, nullableStringValue(parent), block["type"], sort, preview, changedAt, name, string(encoded), memo)
		return err
	}
	insertReference, err := tx.Prepare(`INSERT OR IGNORE INTO entity_references
		(source_type,source_id,source_note_id,target_type,target_id,reference_kind,created_at) VALUES('note_block',?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer insertReference.Close()
	blocks, _ := document["blocks"].([]any)
	var visit func([]any, *string) error
	visit = func(items []any, parentID *string) error {
		for index, raw := range items {
			block, ok := raw.(map[string]any)
			if !ok {
				return ErrInvalidTaskCard
			}
			id, _ := block["id"].(string)
			if err := indexBlock(block, parentID, index, truncateRunes(noteBlockText(block), 500)); err != nil {
				return err
			}
			content, _ := block["content"].([]any)
			for position, value := range content {
				inline, _ := value.(map[string]any)
				if inline["type"] == "image" {
					props, _ := inline["props"].(map[string]any)
					alt, _ := props["alt"].(string)
					if err := indexBlock(inline, &id, position, alt); err != nil {
						return err
					}
				}
			}
			for _, reference := range noteBlockReferences(block) {
				if _, err := insertReference.Exec(id, noteID, reference[0], reference[1], reference[2], changedAt); err != nil {
					return err
				}
			}
			if nested, ok := block["children"].([]any); ok && len(nested) > 0 {
				parent := id
				if err := visit(nested, &parent); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := visit(blocks, nil); err != nil {
		return err
	}
	var split int
	if err = tx.QueryRow("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='workspace_items'").Scan(&split); err != nil {
		return err
	}
	if split != 0 {
		updated, updateErr := updateOneItem(tx, "UPDATE notes SET markdown_projection=? WHERE id=?", markdown, noteID)
		if updateErr != nil {
			return updateErr
		}
		if !updated {
			return ErrInvalidWorkspace
		}
		_, err = tx.Exec("UPDATE workspace_items SET updated_at=MAX(updated_at,?) WHERE id=?", changedAt, noteID)
		return err
	}
	_, err = tx.Exec(`UPDATE cards SET content=?,updated_at=MAX(updated_at,?) WHERE id=?`,
		markdown, changedAt, noteID)
	return err
}

func projectSyncedNoteDocument(document map[string]any) (string, string) {
	blocks, _ := document["blocks"].([]any)
	markdown, plain := projectSyncedBlocks(blocks)
	return trimProjectedMarkdown(strings.Join(markdown, "\n\n")), strings.TrimRight(strings.Join(plain, "\n"), "\n")
}

func projectSyncedBlocks(items []any) ([]string, []string) {
	markdown, plain := []string{}, []string{}
	for _, raw := range items {
		block, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		blockType, _ := block["type"].(string)
		inlineMarkdown, inlinePlain := projectNoteInline(block["content"])
		nested, _ := block["children"].([]any)
		nestedMarkdown, nestedPlain := projectSyncedBlocks(nested)
		props, _ := block["props"].(map[string]any)
		line := inlineMarkdown
		switch blockType {
		case "heading":
			level := minInt(6, maxInt(1, intJSON(props["level"], 1)))
			line = strings.Repeat("#", level) + " " + line
		case "blockquote":
			parts := strings.Split(inlineMarkdown, "\n")
			for index := range parts {
				parts[index] = "> " + parts[index]
			}
			line = strings.Join(parts, "\n")
		case "code_block":
			language, _ := props["language"].(string)
			line = "```" + language + "\n" + inlinePlain + "\n```"
		case "divider":
			line = "---"
		case "image":
			source, _ := props["src"].(string)
			alt, _ := props["alt"].(string)
			line = "![" + escapeMarkdown(alt) + "](" + source + ")"
		case "math_block":
			latex, _ := props["latex"].(string)
			if latex == "" {
				latex = inlinePlain
			}
			line, inlinePlain = "$$\n"+latex+"\n$$", latex
		case "block_embed":
			targetID, _ := props["targetId"].(string)
			if targetID != "" {
				targetType, _ := props["targetType"].(string)
				if targetType == "" {
					targetType = "note_block"
				}
				label, _ := props["label"].(string)
				if label == "" {
					label = targetID
				}
				line = "[" + escapeMarkdown(label) + "](yishankanban-embed://" + targetType + "/" + urlEncode(targetID) + ")"
			}
		case "task_list_item":
			checked, _ := props["checked"].(bool)
			mark := " "
			if checked {
				mark = "x"
			}
			line = "- [" + mark + "] " + line
		case "bullet_list_item", "list_item":
			line = "- " + line
		case "ordered_list_item":
			line = "1. " + line
		}
		if !map[string]bool{"bullet_list": true, "ordered_list": true, "task_list": true, "table": true,
			"table_row": true, "details": true, "details_content": true}[blockType] {
			markdown = append(markdown, line)
			if inlinePlain != "" || blockType == "math_block" {
				plain = append(plain, inlinePlain)
			}
		}
		indent := ""
		if strings.HasSuffix(blockType, "_list_item") || blockType == "list_item" {
			indent = "  "
		}
		for _, value := range nestedMarkdown {
			markdown = append(markdown, indent+value)
		}
		plain = append(plain, nestedPlain...)
	}
	return markdown, plain
}

func projectNoteInline(raw any) (string, string) {
	items, _ := raw.([]any)
	markdown, plain := strings.Builder{}, strings.Builder{}
	for _, value := range items {
		inline, ok := value.(map[string]any)
		if !ok {
			continue
		}
		typeName, _ := inline["type"].(string)
		switch typeName {
		case "image":
			props, _ := inline["props"].(map[string]any)
			src, _ := props["src"].(string)
			alt, _ := props["alt"].(string)
			markdown.WriteString("![" + escapeMarkdown(alt) + "](" + src + ")")
			plain.WriteString(alt)
		case "line_break":
			markdown.WriteString("  \n")
			plain.WriteString("\n")
		case "math_inline":
			latex, _ := inline["latex"].(string)
			markdown.WriteString("$" + strings.ReplaceAll(latex, "$", "\\$") + "$")
			plain.WriteString(latex)
		case "entity_reference":
			targetID, _ := inline["targetId"].(string)
			targetType, _ := inline["targetType"].(string)
			label, _ := inline["label"].(string)
			if label == "" {
				label = targetID
			}
			markdown.WriteString("[" + escapeMarkdown(label) + "](yishankanban-ref://" + targetType + "/" + urlEncode(targetID) + ")")
			plain.WriteString(label)
		case "text":
			text, _ := inline["text"].(string)
			formatted := escapeMarkdown(text)
			marks, _ := inline["marks"].([]any)
			for _, rawMark := range marks {
				mark, _ := rawMark.(map[string]any)
				markType, _ := mark["type"].(string)
				switch markType {
				case "bold":
					formatted = "**" + formatted + "**"
				case "italic":
					formatted = "*" + formatted + "*"
				case "strike":
					formatted = "~~" + formatted + "~~"
				case "code":
					formatted = "`" + strings.ReplaceAll(formatted, "`", "\\`") + "`"
				case "subscript":
					formatted = "<sub>" + formatted + "</sub>"
				case "superscript":
					formatted = "<sup>" + formatted + "</sup>"
				case "highlight":
					formatted = "==" + formatted + "=="
				case "link":
					attrs, _ := mark["attrs"].(map[string]any)
					if href, ok := attrs["href"].(string); ok {
						formatted = "[" + formatted + "](" + href + ")"
					}
				}
			}
			markdown.WriteString(formatted)
			plain.WriteString(text)
		}
	}
	return markdown.String(), plain.String()
}

func noteBlockText(block map[string]any) string {
	_, text := projectNoteInline(block["content"])
	if block["type"] == "math_block" {
		props, _ := block["props"].(map[string]any)
		if latex, ok := props["latex"].(string); ok && latex != "" {
			if text == "" {
				return strings.TrimSpace(latex)
			}
			return strings.TrimSpace(text + "\n" + latex)
		}
	}
	return strings.TrimSpace(text)
}

func noteBlockReferences(block map[string]any) [][3]string {
	result := [][3]string{}
	content, _ := block["content"].([]any)
	for _, raw := range content {
		inline, _ := raw.(map[string]any)
		if inline["type"] != "entity_reference" {
			continue
		}
		targetType, typeOK := inline["targetType"].(string)
		targetID, idOK := inline["targetId"].(string)
		if typeOK && idOK && validReferenceType(targetType) && targetID != "" {
			kind := "inline"
			if block["type"] == "block_embed" {
				kind = "embed"
			}
			result = append(result, [3]string{targetType, targetID, kind})
		}
	}
	props, _ := block["props"].(map[string]any)
	if block["type"] == "block_embed" {
		targetType, typeOK := props["targetType"].(string)
		targetID, idOK := props["targetId"].(string)
		if typeOK && idOK && validReferenceType(targetType) && targetID != "" {
			result = append(result, [3]string{targetType, targetID, "embed"})
		}
	}
	if block["type"] == "task_list_item" {
		if targetID, ok := props["boundTaskId"].(string); ok && targetID != "" {
			result = append(result, [3]string{"card", targetID, "task_binding"})
		}
	}
	return result
}

// JS String.length counts UTF-16 code units, including surrogate pairs.
func validNoteField(value any, limit int, required bool) bool {
	text, ok := value.(string)
	if !ok {
		return false
	}
	text = strings.TrimSpace(text)
	return (!required || text != "") && len(utf16.Encode([]rune(text))) <= limit
}

func validNoteMetadata(node map[string]any) bool {
	raw, exists := node["metadata"]
	if !exists {
		return true
	}
	meta, ok := raw.(map[string]any)
	if !ok {
		return false
	}
	if value, exists := meta["name"]; exists && !validNoteField(value, 120, false) {
		return false
	}
	if value, exists := meta["memo"]; exists && !validNoteField(value, 1000, false) {
		return false
	}
	if value, exists := meta["aliases"]; exists {
		aliases, ok := value.([]any)
		if !ok || len(aliases) > 20 {
			return false
		}
		for _, alias := range aliases {
			if !validNoteField(alias, 120, true) {
				return false
			}
		}
	}
	return true
}

func validSyncedNoteBlock(id string, block map[string]any) bool {
	typeName, ok := block["type"].(string)
	if !ok || !validNoteBlockTypes[typeName] || strings.TrimSpace(id) == "" || len(utf16.Encode([]rune(id))) > 200 || !validNoteMetadata(block) {
		return false
	}
	if raw, exists := block["content"]; exists {
		items, ok := raw.([]any)
		if !ok {
			return false
		}
		for _, item := range items {
			inline, ok := item.(map[string]any)
			if !ok {
				return false
			}
			kind, _ := inline["type"].(string)
			if kind == "image" {
				key, _ := inline["id"].(string)
				props, _ := inline["props"].(map[string]any)
				src, _ := props["src"].(string)
				if strings.TrimSpace(key) == "" || len(utf16.Encode([]rune(key))) > 200 || src == "" || !validNoteMetadata(inline) {
					return false
				}
				continue
			}
			if kind != "text" && kind != "entity_reference" && kind != "line_break" && kind != "math_inline" {
				return false
			}
		}
	}
	return true
}

func validReferenceType(value string) bool {
	return value == "note" || value == "note_block" || value == "card"
}
func cloneJSONMap(value map[string]any) map[string]any {
	encoded, _ := json.Marshal(value)
	result := map[string]any{}
	_ = json.Unmarshal(encoded, &result)
	return result
}
func nullableStringValue(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}
func truncateRunes(value string, limit int) string {
	runes := []rune(value)
	if len(runes) > limit {
		return string(runes[:limit])
	}
	return value
}
func intJSON(value any, fallback int) int {
	if number, ok := value.(float64); ok {
		return int(number)
	}
	return fallback
}
func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
func urlEncode(value string) string { return url.PathEscape(value) }
func escapeMarkdown(value string) string {
	replacer := strings.NewReplacer("\\", "\\\\", "`", "\\`", "*", "\\*", "_", "\\_", "[", "\\[", "]", "\\]", "<", "\\<", ">", "\\>")
	return replacer.Replace(value)
}
func trimProjectedMarkdown(value string) string {
	for strings.Contains(value, "\n\n\n") {
		value = strings.ReplaceAll(value, "\n\n\n", "\n\n")
	}
	return strings.TrimRight(value, "\n")
}

// Carry unrecognized fields across projections from clients that only know
// the current editor schema. Match by stable IDs, never by a block's position.
func carryNoteExtensions(previous, next map[string]any) error {
	copyExtras := func(src, dst map[string]any, known string) {
		for key, value := range src {
			if _, present := dst[key]; !present && !strings.Contains(" "+known+" ", " "+key+" ") {
				dst[key] = value
			}
		}
	}
	if next == nil {
		return ErrInvalidTaskCard
	}
	copyExtras(previous, next, "documentId version blocks")
	old := map[string]map[string]any{}
	var walk func([]any, int, bool) error
	walk = func(items []any, depth int, collect bool) error {
		if depth > 128 {
			return ErrInvalidTaskCard
		}
		for _, item := range items {
			block, ok := item.(map[string]any)
			if !ok {
				return ErrInvalidTaskCard
			}
			id, _ := block["id"].(string)
			if collect {
				if !validSyncedNoteBlock(id, block) {
					return ErrInvalidTaskCard
				}
				old[id] = block
			} else if prior := old[id]; prior != nil && prior["type"] == block["type"] {
				copyExtras(prior, block, "id type children content props metadata")
				if metadata, ok := prior["metadata"].(map[string]any); ok {
					target, _ := block["metadata"].(map[string]any)
					if target == nil {
						target = map[string]any{}
					}
					copyExtras(metadata, target, "name aliases memo")
					if len(target) > 0 {
						block["metadata"] = target
					}
				}
				images := map[string]map[string]any{}
				before, _ := prior["content"].([]any)
				for _, raw := range before {
					node, _ := raw.(map[string]any)
					if node["type"] == "image" {
						key, _ := node["id"].(string)
						images[key] = node
					}
				}
				after, _ := block["content"].([]any)
				for _, raw := range after {
					node, _ := raw.(map[string]any)
					if node["type"] == "image" {
						key, _ := node["id"].(string)
						copyExtras(images[key], node, "id type props metadata")
					}
				}
			}
			children, _ := block["children"].([]any)
			if err := walk(children, depth+1, collect); err != nil {
				return err
			}
		}
		return nil
	}
	before, _ := previous["blocks"].([]any)
	after, _ := next["blocks"].([]any)
	if err := walk(before, 0, true); err != nil {
		return err
	}
	return walk(after, 0, false)
}
