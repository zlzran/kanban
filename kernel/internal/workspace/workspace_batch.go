package workspace

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

type EntityTarget struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}
type WorkspacePatch struct {
	CardID          string         `json:"cardId"`
	ExpectedVersion *int64         `json:"expectedVersion,omitempty"`
	Patch           map[string]any `json:"patch"`
}
type WorkspaceMutations struct {
	FreeEdition       bool             `json:"freeEdition,omitempty"`
	Single            bool             `json:"single,omitempty"`
	Outline           *OutlineMutation `json:"outline,omitempty"`
	Manage            *ManageMutation  `json:"manage,omitempty"`
	HistoryBoardIDs   *[]string        `json:"historyBoardIds,omitempty"`
	ProjectCreates    []Project        `json:"projectCreates"`
	BoardCreates      []KanbanShell    `json:"boardCreates"`
	TagCreates        []Tag            `json:"tagCreates"`
	ProjectLifecycles []struct {
		ProjectID             string
		ArchivedAt, DeletedAt *string
	} `json:"projectLifecycles"`
	Projects []struct {
		ProjectID string
		Patch     map[string]any
	} `json:"projects"`
	Boards []struct {
		BoardID string
		Patch   map[string]any
	} `json:"boards"`
	Tags []struct {
		TagID string
		Patch map[string]any
	} `json:"tags"`
	AppStates []struct {
		Key   string
		Patch map[string]any
	} `json:"appStates"`
	Cards *struct {
		OrderedCreates      bool                  `json:"orderedCreates,omitempty"`
		BoundVersions       map[string]int64      `json:"boundVersions,omitempty"`
		CreatedNoteRevision *int64                `json:"createdNoteRevision,omitempty"`
		RequireLeafTasks    bool                  `json:"requireLeafTasks,omitempty"`
		CompleteOccurrence  *OccurrenceCompletion `json:"completeOccurrence,omitempty"`
		Patches             []WorkspacePatch      `json:"patches"`
		Creates             []Card                `json:"creates"`
		Positions           []CardPosition        `json:"positions"`
		Deletes             []string              `json:"deletes"`
	} `json:"cards"`
	PermanentDeletes []EntityTarget `json:"permanentDeletes"`
	Note             *NoteEdit      `json:"note,omitempty"`
}

type NoteEdit struct {
	keepBindings          bool
	ID                    string
	ExpectedVersion       int64
	Action, Title, Status string
}
type SourceRevision struct {
	CardID   string `json:"cardId"`
	NoteID   string `json:"noteId"`
	Revision int64  `json:"revision"`
}
type WorkspaceResult struct {
	BoundVersions             map[string]int64 `json:"boundVersions,omitempty"`
	CreatedProjects           []Project        `json:"createdProjects,omitempty"`
	Notes                     []map[string]any `json:"notes"`
	Sort                      float64          `json:"sort"`
	Changed                   []OutlineChange  `json:"changed"`
	Cards                     []Card           `json:"cards"`
	DeletedIDs                []string         `json:"deletedIds"`
	SourceNoteRevisions       []SourceRevision `json:"sourceNoteRevisions"`
	AffectedSourceTaskIDs     []string         `json:"affectedSourceTaskIds"`
	AffectedRecurrenceTaskIDs []string         `json:"affectedRecurrenceTaskIds"`
	BoardIDs                  []string         `json:"boardIds"`
	ProjectIDs                []string         `json:"projectIds"`
	TagIDs                    []string         `json:"tagIds"`
	AppStateKeys              []string         `json:"appStateKeys"`
	PermanentlyDeleted        []EntityTarget   `json:"permanentlyDeleted"`
	Fields                    []string         `json:"fields"`
	Status                    string           `json:"status"`
}

func uniqueValues[T comparable](items []T) []T {
	out := make([]T, 0, len(items))
	seen := map[T]bool{}
	for _, v := range items {
		if !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}

// MutateWorkspace owns the only transaction and replay receipt. Each nested
// entity command uses its normal validations and event/outbox writers.
func (r *Repository) MutateWorkspace(command string, b WorkspaceMutations) (WorkspaceResult, error) {
	var zero WorkspaceResult
	if !r.writable {
		return zero, ErrReadOnly
	}
	c := b.Cards
	if !validCommandID(command) || c == nil || c.Creates == nil || c.Patches == nil || len(c.Creates) > 500 || len(c.Patches) > 500 || len(c.Deletes) > 500 || len(c.Positions) > 100000 || len(b.AppStates) > 20 {
		return zero, ErrInvalidTaskCard
	}
	for _, n := range []int{len(b.ProjectCreates), len(b.BoardCreates), len(b.TagCreates), len(b.Projects), len(b.Boards), len(b.Tags), len(b.ProjectLifecycles), len(b.PermanentDeletes)} {
		if n > 100 {
			return zero, ErrInvalidTaskCard
		}
	}
	if c.CompleteOccurrence != nil && (len(c.Patches)+len(c.Creates)+len(c.Deletes)+len(c.Positions) != 0 || b.Note != nil || b.Outline != nil || b.Manage != nil) {
		return WorkspaceResult{}, ErrInvalidTaskCard
	}
	if b.Single && (c.CreatedNoteRevision != nil || len(c.Patches) != 1 || len(c.Creates)+len(c.Positions)+len(c.Deletes)+len(b.ProjectCreates)+len(b.BoardCreates)+len(b.TagCreates)+len(b.Projects)+len(b.Boards)+len(b.Tags)+len(b.ProjectLifecycles)+len(b.PermanentDeletes)+len(b.AppStates) > 0 || b.Note != nil || b.Outline != nil || b.Manage != nil) {
		return zero, ErrInvalidTaskCard
	}
	encoded, err := json.Marshal(b)
	if err != nil {
		return zero, err
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(encoded))
	tx, err := r.db.BeginTx(context.Background(), nil)
	if err != nil {
		return zero, err
	}
	defer tx.Rollback()
	var raw string
	var receipt struct {
		Digest string
		Result WorkspaceResult
	}
	err = tx.QueryRow("SELECT response_json FROM kernel_commands WHERE command_id=?", command).Scan(&raw)
	if err == nil {
		if json.Unmarshal([]byte(raw), &receipt) != nil || receipt.Digest != digest {
			return zero, ErrConflict
		}
		return receipt.Result, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return zero, err
	}
	receipt.Digest = digest
	out := &receipt.Result
	out.Cards = []Card{}
	out.SourceNoteRevisions = []SourceRevision{}
	out.AffectedRecurrenceTaskIDs = []string{}
	out.Fields = []string{}
	out.Status = "applied"
	if b.HistoryBoardIDs != nil {
		if err = checkHistoryTx(tx, b); err != nil {
			return zero, err
		}
	}
	checkCount, err := projectCountGuard(tx, b.FreeEdition && len(b.ProjectCreates)+len(b.Projects)+len(b.ProjectLifecycles) > 0)
	if err != nil {
		return zero, err
	}
	checkKanbans, err := kanbanCountGuard(tx, b.FreeEdition && (len(b.BoardCreates)+len(b.Boards) > 0 || b.Manage != nil))
	if err != nil {
		return zero, err
	}
	scoped := &Repository{batchTx: tx, writable: true, batchResult: out}
	if err = scoped.applyOwners(command, b, out); err != nil {
		return zero, err
	}
	if err = applyBatchCards(tx, command, b, out); err != nil {
		return zero, err
	}
	noteIDs := []string{}
	if b.Note != nil {
		noteIDs = append(noteIDs, b.Note.ID)
	}
	if b.Outline != nil {
		for _, entry := range b.Outline.Entries {
			noteIDs = append(noteIDs, entry.ID)
		}
	}
	out.Notes = []map[string]any{}
	if len(noteIDs) > 0 {
		out.Notes, err = snapshotNotes(tx, noteIDs)
		if err != nil {
			return zero, err
		}
	}
	for _, item := range uniqueValues(b.PermanentDeletes) {
		if b.HistoryBoardIDs != nil {
			err = undoCreatedTarget(tx, command, item)
		} else {
			err = scoped.purgeInactiveTarget(command, item)
		}
		if err != nil {
			return zero, err
		}
	}
	if err = checkKanbans(); err != nil {
		return zero, err
	}
	if err = checkCount(); err != nil {
		return zero, err
	}
	out.PermanentlyDeleted = uniqueValues(b.PermanentDeletes)
	out.BoardIDs = uniqueValues(out.BoardIDs)
	out.ProjectIDs = uniqueValues(out.ProjectIDs)
	out.TagIDs = uniqueValues(out.TagIDs)
	out.AppStateKeys = uniqueValues(out.AppStateKeys)
	out.DeletedIDs = uniqueValues(out.DeletedIDs)
	out.AffectedSourceTaskIDs = uniqueValues(out.AffectedSourceTaskIDs)
	saved, err := json.Marshal(receipt)
	if err != nil {
		return zero, err
	}
	if _, err = tx.Exec("INSERT INTO kernel_commands(command_id,response_json,created_at) VALUES(?,?,?)", command, string(saved), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		return zero, err
	}
	if err = tx.Commit(); err != nil {
		return zero, err
	}
	return *out, nil
}

func (r *Repository) applyOwners(command string, b WorkspaceMutations, out *WorkspaceResult) error {
	tx := r.batchTx
	projectPatch := func(id string, patch map[string]any) error {
		p, err := readProject(tx, id)
		if err != nil {
			return err
		}
		if _, err = r.PatchProject(command, id, p.RecordVersion, patch); err != nil {
			return err
		}
		out.ProjectIDs = append(out.ProjectIDs, id)
		return nil
	}
	for _, l := range b.ProjectLifecycles {
		if err := projectPatch(l.ProjectID, map[string]any{"archivedAt": nullableValue(l.ArchivedAt), "deletedAt": nullableValue(l.DeletedAt)}); err != nil {
			return err
		}
	}
	for _, p := range b.ProjectCreates {
		created, err := r.CreateProject(command, p)
		if err != nil {
			return err
		}
		out.CreatedProjects = append(out.CreatedProjects, created.Project)
		out.ProjectIDs = append(out.ProjectIDs, p.ID)
	}
	for _, p := range b.Projects {
		if err := projectPatch(p.ProjectID, p.Patch); err != nil {
			return err
		}
	}
	for _, k := range b.BoardCreates {
		if _, err := r.CreateKanban(command, k); err != nil {
			return err
		}
		out.BoardIDs = append(out.BoardIDs, k.ID)
	}
	for _, k := range b.Boards {
		current, err := readKanban(tx, k.BoardID)
		if err != nil {
			return err
		}
		if _, err = r.PatchKanban(command, k.BoardID, current.RecordVersion, k.Patch); err != nil {
			return err
		}
		out.BoardIDs = append(out.BoardIDs, k.BoardID)
	}
	for _, t := range b.TagCreates {
		if _, err := r.CreateTag(command, t); err != nil {
			return err
		}
		out.TagIDs = append(out.TagIDs, t.ID)
	}
	for _, t := range b.Tags {
		var version int64
		if err := tx.QueryRow("SELECT record_version FROM tags WHERE id=?", t.TagID).Scan(&version); err != nil {
			return err
		}
		if _, err := r.PatchTag(command, t.TagID, version, t.Patch); err != nil {
			return err
		}
		out.TagIDs = append(out.TagIDs, t.TagID)
	}
	for _, a := range b.AppStates {
		switch a.Key {
		case "display_settings", "inbox_settings", "important_settings", "tag_view_settings", "page_filter_settings", "theme_settings", "focus_settings", "shortcuts":
		case "navigation":
			if value := a.Patch["lastProjectId"]; value != nil {
				if _, ok := value.(string); !ok {
					return ErrInvalidAppState
				}
			}
			if view, ok := a.Patch["lastView"].(string); !ok || !containsString([]string{"boards", "inbox", "now", "flagged", "overdue", "habits", "tags", "statistics", "settings"}, view) {
				return ErrInvalidAppState
			}
			a.Patch = map[string]any{"lastView": a.Patch["lastView"], "lastProjectId": a.Patch["lastProjectId"]}
		default:
			return ErrInvalidAppState
		}
		if err := patchAppStateTx(tx, a.Key, a.Patch); err != nil {
			return err
		}
		if _, err := insertEvent(tx, command, "app_state", a.Key, "updated", []string{"*"}, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			return err
		}
		out.AppStateKeys = append(out.AppStateKeys, a.Key)
	}
	return nil
}

func checkHistoryTx(tx *sql.Tx, b WorkspaceMutations) error {
	ids, _ := json.Marshal(b.Cards.Deletes)
	boards, _ := json.Marshal(*b.HistoryBoardIDs)
	var unsafe bool
	if len(b.Cards.Deletes) > 0 {
		if err := tx.QueryRow(`WITH gone(id) AS (SELECT value FROM json_each(?))
   SELECT EXISTS(SELECT 1 FROM cards WHERE (parent_id IN gone OR generated_by_rule_id IN gone) AND id NOT IN gone)`, string(ids)).Scan(&unsafe); err != nil {
			return err
		}
		if unsafe {
			return ErrConflict
		}
	}
	for _, item := range b.PermanentDeletes {
		var err error
		switch item.Type {
		case "project":
			err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM boards WHERE project_id=? AND (id NOT IN (SELECT value FROM json_each(?)) OR EXISTS(SELECT 1 FROM cards WHERE board_id=boards.id)))", item.ID, string(boards)).Scan(&unsafe)
		case "board":
			err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM cards WHERE board_id=?)", item.ID).Scan(&unsafe)
		case "tag":
			err = tx.QueryRow("SELECT EXISTS(SELECT 1 FROM tags WHERE parent_id=?) OR EXISTS(SELECT 1 FROM card_tags WHERE tag_id=?)", item.ID, item.ID).Scan(&unsafe)
		default:
			continue
		}
		if err != nil {
			return err
		}
		if unsafe {
			return ErrConflict
		}
	}
	return nil
}

// Read the current version and validate lifecycle inside the enclosing write transaction.
func (r *Repository) purgeInactiveTarget(command string, item EntityTarget) error {
	table := map[string]string{"project": "projects", "board": "boards", "card": "cards", "tag": "tags", "habit": "habits"}[item.Type]
	if table == "" || item.ID == "" {
		return ErrInvalidTaskCard
	}
	var version int64
	err := r.batchTx.QueryRow("SELECT record_version FROM "+table+" WHERE id=?", item.ID).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	switch item.Type {
	case "project":
		_, err = r.PermanentlyDeleteProject(command, item.ID, version)
	case "board":
		_, err = r.PermanentlyDeleteKanban(command, item.ID, version)
	case "card":
		_, err = purgeCardTx(r.batchTx, command, item.ID, version)
	case "tag":
		_, err = r.PermanentlyDeleteTag(command, item.ID, version)
	case "habit":
		_, err = r.PermanentlyDeleteHabit(command, item.ID, version)
	}
	return err
}

// Undoing creation can remove an active object after checkHistoryTx.
func undoCreatedTarget(tx *sql.Tx, command string, item EntityTarget) error {
	table := map[string]string{"project": "projects", "board": "boards", "tag": "tags"}[item.Type]
	if table == "" || item.ID == "" {
		return ErrInvalidTaskCard
	}
	id := item.ID
	var rev, version int64
	where := " WHERE id=?"

	err := tx.QueryRow("SELECT sync_revision,record_version FROM "+table+where, id).Scan(&rev, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if item.Type == "tag" {
		current, e := readTag(tx, id)
		if e != nil {
			return e
		}
		_, e = purgeTagTx(tx, command, current)
		return e
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if err = enqueueGenericSync(tx, item.Type, id, "delete", map[string]any{"permanentlyDeleted": true, "deletedAt": now}, rev, version+1); err != nil {
		return err
	}
	if _, err = insertEvent(tx, command, item.Type, id, "deleted", []string{"*"}, now); err != nil {
		return err
	}
	switch item.Type {
	case "project":
		if _, err = tx.Exec("DELETE FROM cards WHERE board_id IN (SELECT id FROM boards WHERE project_id=?)", id); err != nil {
			return err
		}
		_, err = tx.Exec("DELETE FROM boards WHERE project_id=?", id)
	case "board":
		_, err = tx.Exec("DELETE FROM cards WHERE board_id=?", id)

	}
	if err != nil {
		return err
	}
	_, err = tx.Exec("DELETE FROM "+table+where, id)
	return err
}

func applyBatchCards(tx *sql.Tx, command string, b WorkspaceMutations, out *WorkspaceResult) error {
	c := b.Cards
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if b.Outline != nil || b.Manage != nil {
		if b.Note != nil || len(c.Creates)+len(c.Patches)+len(c.Deletes)+len(c.Positions)+len(b.PermanentDeletes)+len(out.ProjectIDs)+len(out.BoardIDs)+len(out.TagIDs)+len(out.AppStateKeys) != 0 {
			return ErrInvalidTaskCard
		}
		if b.Manage != nil {
			if b.Outline != nil {
				return ErrInvalidTaskCard
			}
			return manageNoteTx(tx, command, *b.Manage, out, now)
		}
		return outlineTx(tx, command, *b.Outline, out, now)
	}
	if n := b.Note; n != nil {
		if len(c.Creates)+len(c.Patches)+len(c.Deletes)+len(c.Positions)+len(b.PermanentDeletes)+len(out.ProjectIDs)+len(out.BoardIDs)+len(out.TagIDs)+len(out.AppStateKeys) != 0 || n.ExpectedVersion < 1 {
			return ErrInvalidTaskCard
		}
		return editNoteMetadataTx(tx, command, *n, out, now)
	}
	ids := []string{}
	if c.CreatedNoteRevision != nil && *c.CreatedNoteRevision == 1 {
		if len(c.Patches) == 0 {
			return ErrConflict
		}
		notes := make([]string, 0, len(c.Patches))
		restore := c.Patches[0].Patch["lifecycleStatus"] == "normal"
		for _, p := range c.Patches {
			if (p.Patch["lifecycleStatus"] == "normal") != restore || (!restore && p.Patch["status"] != "deleted") {
				return ErrConflict
			}
			notes = append(notes, p.CardID)
		}
		if err := replayImportedTodos(tx, command, notes, c.BoundVersions, restore, out, now); err != nil {
			return err
		}
	}
	if c.RequireLeafTasks || c.CreatedNoteRevision != nil {
		// Undoing a creation must not hide children added later. Check the
		// entire batch in the same transaction as the versioned patches.
		targets := make([]string, 0, len(c.Patches))
		for _, patch := range c.Patches {
			if patch.ExpectedVersion == nil {
				return ErrInvalidTaskCard
			}
			targets = append(targets, patch.CardID)
		}
		raw, err := json.Marshal(targets)
		if err != nil {
			return err
		}
		var hasChildren bool
		if err = tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM cards WHERE parent_id IN
			(SELECT value FROM json_each(?)) AND lifecycle_status <> 'deleted')`, string(raw)).Scan(&hasChildren); err != nil {
			return err
		}
		if hasChildren {
			return ErrConflict
		}
	}
	if c.CompleteOccurrence != nil {
		id, err := completeOccurrenceTx(tx, command, *c.CompleteOccurrence, time.Now())
		if err != nil {
			return err
		}
		ids = append(ids, id)
	}
	for _, item := range c.Patches {
		if item.CardID == "" || len(item.Patch) == 0 || (item.ExpectedVersion != nil && *item.ExpectedVersion < 1) {
			return ErrInvalidTaskCard
		}
		current, err := readTaskCardTx(tx, item.CardID)
		if err != nil {
			return err
		}
		if c.RequireLeafTasks && (current.CardType != "task" || current.RepeatInstance ||
			current.GeneratedByRuleID != nil || current.SourceNoteBlockID != nil) {
			return ErrConflict
		}
		if item.ExpectedVersion != nil && *item.ExpectedVersion != current.RecordVersion {
			if b.Single {
				out.Status = "conflict"
				out.Cards = []Card{current}
				return nil
			}
			return ErrConflict
		}
		patch := normalizedTaskDirectoryPatch(item.Patch)
		if rev := c.CreatedNoteRevision; rev != nil {
			if current.CardType != "note" || (*rev != 0 && *rev != 1) || strings.HasPrefix(item.CardID, "ys-home-v1:") {
				return ErrConflict
			}
			var revision int64
			if err := tx.QueryRow("SELECT revision FROM note_documents WHERE note_id=? AND (?=1 OR NOT EXISTS (SELECT 1 FROM entity_references WHERE source_note_id=? AND reference_kind='task_binding'))", item.CardID, *rev, item.CardID).Scan(&revision); err != nil || revision != *rev {
				return ErrConflict
			}
			if patch["lifecycleStatus"] == "normal" {
				if err := manageNoteTx(tx, command, ManageMutation{ID: item.CardID, Version: current.RecordVersion, Revision: rev, Action: "restore", Lifecycle: "deleted"}, out, now); err != nil {
					return err
				}
				if out.Status == "conflict" {
					return ErrConflict
				}
				ids = append(ids, item.CardID)
				continue
			}
			if patch["status"] != "deleted" {
				return ErrInvalidTaskCard
			}
		}
		if patch["status"] == "deleted" || patch["lifecycleStatus"] == "deleted" {
			if current.CardType == "note" {
				for key := range patch {
					switch key {
					case "status", "lifecycleStatus", "executionStatus", "statusBeforeDelete", "statusChangedAt":
					default:
						return ErrInvalidTaskCard
					}
				}
				if err = editNoteMetadataTx(tx, command, NoteEdit{ID: item.CardID, ExpectedVersion: current.RecordVersion, Action: "delete", keepBindings: c.CreatedNoteRevision != nil && *c.CreatedNoteRevision == 1}, out, now); err != nil {
					return err
				}
				if out.Status == "conflict" {
					return ErrConflict
				}
				ids = append(ids, item.CardID)
				continue
			}
			patch["status"] = "deleted"
			patch["lifecycleStatus"] = "deleted"
			patch["executionStatus"] = current.ExecutionStatus
			if current.Status != "deleted" {
				patch["statusBeforeDelete"] = current.Status
			}
			if patch["statusChangedAt"] == nil {
				patch["statusChangedAt"] = now
			}
		}
		disable := current.RepeatEnabled && patch["repeatEnabled"] == false
		if disable {
			if _, ok := patch["cardType"]; !ok {
				patch["cardType"] = "directory"
				patch["isDirectory"] = true
			}
			delete(patch, "repeatEnabled")
		}
		if _, set := patch["status"]; set && patch["status"] != "deleted" {
			if _, ok := patch["executionStatus"]; !ok {
				execution := patch["status"]
				if execution == "abandoned" {
					execution = "paused"
				}
				patch["executionStatus"] = execution
			}
			if _, ok := patch["lifecycleStatus"]; !ok {
				patch["lifecycleStatus"] = "normal"
			}
		}
		if !validTaskStatusPatch(patch) || !validTaskDirectoryPatch(patch) {
			return ErrInvalidTaskCard
		}
		if disable {
			patch["repeatEnabled"] = false
			if err = detachInstancesTx(tx, command, item.CardID, now, out); err != nil {
				return err
			}
		}
		changed, err := patchTaskTx(tx, command, item.CardID, current.RecordVersion, patch)
		if err != nil {
			return err
		}
		if changed.Event != nil {
			rev, err := mirrorBoundTask(tx, command, changed.Card, patch)
			if err != nil {
				return err
			}
			if rev != nil {
				out.SourceNoteRevisions = append(out.SourceNoteRevisions, SourceRevision{changed.Card.ID, *changed.Card.SourceNoteID, *rev})
			}
		}
		ids = append(ids, item.CardID)
	}
	seen := map[string]bool{}
	for _, card := range c.Creates {
		if card.ID == "" || card.BoardID == "" || (!isCreatableTaskDirectory(card) && !isCreatableNote(card) && !isCreatableRecurrenceRule(card) && !isCreatableGeneratedInstance(card)) {
			return ErrInvalidTaskCard
		}
		if !seen[card.BoardID] {
			if err := ensureSpecialInboxKanban(tx, card.BoardID); err != nil {
				return err
			}
			seen[card.BoardID] = true
		}
		ids = append(ids, card.ID)
	}
	if len(c.Creates) > 0 {
		creates := c.Creates
		if c.OrderedCreates {
			creates = append([]Card(nil), creates...)
			if err := orderNewSiblings(tx, creates); err != nil {
				return err
			}
		}
		if err := insertCardsTx(tx, command, creates, &CardBatchMutationResult{}, false); err != nil {
			return err
		}
	}
	if len(c.Positions) > 0 {
		if _, err := reorderTaskCardsTx(tx, command, c.Positions); err != nil {
			return err
		}
		for _, pos := range c.Positions {
			ids = append(ids, pos.ID)
		}
	}
	gone := map[string]bool{}
	for _, id := range uniqueValues(c.Deletes) {
		if id == "" {
			return ErrInvalidTaskCard
		}
		current, err := readTaskCardTx(tx, id)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if err = enqueueCardSync(tx, "delete", map[string]any{"deletedAt": now}, current); err != nil {
			return err
		}
		if _, err = insertCardEvent(tx, command, current, "deleted", []string{"*"}, now); err != nil {
			return err
		}
		if _, err = tx.Exec("DELETE FROM cards WHERE id=?", id); err != nil {
			return err
		}
		gone[id] = true
		out.DeletedIDs = append(out.DeletedIDs, id)
	}
	for _, id := range uniqueValues(ids) {
		if !gone[id] {
			card, err := readTaskCardTx(tx, id)
			if err != nil {
				return err
			}
			out.Cards = append(out.Cards, card)
		}
	}
	return nil
}

func editNoteMetadataTx(tx *sql.Tx, command string, n NoteEdit, out *WorkspaceResult, now string) error {
	current, err := readTaskCardTx(tx, n.ID)
	if err != nil {
		return err
	}
	if current.CardType != "note" || strings.HasPrefix(current.ID, "ys-home-v1:") {
		return ErrInvalidTaskCard
	}
	if current.RecordVersion != n.ExpectedVersion || current.LifecycleStatus == "deleted" || current.Status == "deleted" {
		out.Status = "conflict"
		return nil
	}
	switch n.Action {
	case "rename":
		if strings.TrimSpace(n.Title) == "" {
			return ErrInvalidTaskCard
		}
		if current.Title == n.Title && !current.TitleAutoGenerated {
			return nil
		}
		out.Fields = []string{"title", "titleAutoGenerated"}
		_, err = patchTaskTx(tx, command, n.ID, n.ExpectedVersion, map[string]any{"title": n.Title, "titleAutoGenerated": false})
		return err
	case "setStatus":
		status := n.Status
		switch status {
		case "paused":
			status = "abandoned"
		case "staged", "in_progress", "done":
		default:
			return ErrInvalidTaskCard
		}
		if current.Status == status && current.ExecutionStatus == n.Status {
			return nil
		}
		out.Fields = []string{"status", "executionStatus", "statusChangedAt"}
		_, err = patchTaskTx(tx, command, n.ID, n.ExpectedVersion, map[string]any{"status": status, "executionStatus": n.Status, "statusChangedAt": now})
		return err
	case "delete":
		if _, err = tx.Exec("UPDATE workspace_items SET status_before_delete=status,status='deleted',lifecycle_status='deleted',status_changed_at=? WHERE id=?", now, n.ID); err != nil {
			return err
		}
		// Group replay hides both sides and must retain the stable binding.
		if !n.keepBindings {
			rows, err := tx.Query("DELETE FROM entity_references WHERE source_note_id=? AND target_type='card' AND reference_kind='task_binding' RETURNING target_id", n.ID)
			if err != nil {
				return err
			}
			for rows.Next() {
				var id string
				if err = rows.Scan(&id); err != nil {
					rows.Close()
					return err
				}
				out.AffectedSourceTaskIDs = append(out.AffectedSourceTaskIDs, id)
			}
			if err = rows.Err(); err != nil {
				rows.Close()
				return err
			}
			if err = rows.Close(); err != nil {
				return err
			}
		}
		out.Fields = []string{"status", "lifecycleStatus", "statusBeforeDelete", "statusChangedAt"}
	default:
		return ErrInvalidTaskCard
	}
	var v int64
	if err = tx.QueryRow("UPDATE workspace_items SET updated_at=?,record_version=record_version+1 WHERE id=? AND record_version=? RETURNING record_version", now, n.ID, n.ExpectedVersion).Scan(&v); err != nil {
		return err
	}
	saved, err := readTaskCardTx(tx, n.ID)
	if err != nil {
		return err
	}
	patch := map[string]any{"updatedAt": now}
	values := map[string]any{"status": saved.Status, "statusChangedAt": now, "lifecycleStatus": "deleted", "statusBeforeDelete": current.Status}
	for _, key := range out.Fields {
		patch[key] = values[key]
	}
	if err = enqueueCardSync(tx, "patch", patch, saved); err != nil {
		return err
	}
	_, err = insertCardEvent(tx, command, saved, "updated", out.Fields, now)
	return err
}

func detachInstancesTx(tx *sql.Tx, command, id, now string, out *WorkspaceResult) error {
	rows, err := tx.Query("SELECT id FROM cards WHERE parent_id=? AND (repeat_instance=1 OR generated_by_rule_id=?)", id, id)
	if err != nil {
		return err
	}
	ids := []string{}
	for rows.Next() {
		var child string
		if err = rows.Scan(&child); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, child)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err = rows.Close(); err != nil {
		return err
	}
	for _, child := range ids {
		if _, err = tx.Exec("UPDATE cards SET repeat_instance=0, generated_by_rule_id=NULL, trigger_at=NULL,repeat_cycle_interval=NULL,repeat_cycle_unit=NULL,updated_at=?,record_version=record_version+1 WHERE id=?", now, child); err != nil {
			return err
		}
		card, err := readTaskCardTx(tx, child)
		if err != nil {
			return err
		}
		if err = enqueueCardSync(tx, "patch", map[string]any{"repeatInstance": false, "generatedByRuleId": nil, "triggerAt": nil, "repeatCycleInterval": nil, "repeatCycleUnit": nil, "updatedAt": now}, card); err != nil {
			return err
		}
		if _, err = insertCardEvent(tx, command, card, "updated", []string{"repeatInstance", "generatedByRuleId", "triggerAt", "repeatCycleInterval", "repeatCycleUnit"}, now); err != nil {
			return err
		}
	}
	out.AffectedRecurrenceTaskIDs = append(out.AffectedRecurrenceTaskIDs, ids...)
	return nil
}

// Allocate ranks against the committed sibling boundary inside the creation transaction.
func orderNewSiblings(tx *sql.Tx, cards []Card) error {
	head := cards[0]
	for _, c := range cards {
		if c.BoardID != head.BoardID || !sameNullableString(c.ParentID, head.ParentID) || (c.CardType != "task" && c.CardType != "directory") || c.RepeatInstance || c.RepeatEnabled {
			return ErrInvalidTaskCard
		}
	}
	var mode string
	var err error
	if head.ParentID == nil {
		err = tx.QueryRow(`SELECT execution_mode FROM boards WHERE id=?`, head.BoardID).Scan(&mode)
	} else {
		err = tx.QueryRow(`SELECT child_mode FROM cards WHERE id=? AND board_id=? AND execution_status!='done' AND lifecycle_status='normal'`, *head.ParentID, head.BoardID).Scan(&mode)
	}
	if err != nil {
		return err
	}
	var first float64
	query := `SELECT COALESCE(MIN(sort),0) FROM cards WHERE board_id=? AND parent_id IS ?`
	if mode == "serial" {
		query = `SELECT COALESCE(MAX(sort),-1) FROM cards WHERE board_id=? AND parent_id IS ?`
	}
	if err = tx.QueryRow(query, head.BoardID, nullableValue(head.ParentID)).Scan(&first); err != nil {
		return err
	}
	if mode == "serial" {
		first++
	} else {
		first -= float64(len(cards))
	}

	for i := range cards {
		cards[i].Sort = first + float64(i)
	}

	return nil
}
