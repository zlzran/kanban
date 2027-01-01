import type { DatabaseSync } from 'node:sqlite'

// Rebuildable access paths only. Shared verbatim with the Kernel. Keep the
// board-wide ordering for max(sort) and the parent prefix for recursive joins.
export const cardIndexesSQL = `
DROP INDEX IF EXISTS idx_cards_board_parent_lifecycle_sort;
DROP INDEX IF EXISTS idx_cards_active_page_filter;
DROP INDEX IF EXISTS idx_cards_parent;
DROP INDEX IF EXISTS idx_cards_generated_by_rule;
DROP INDEX IF EXISTS local_rule_children;
DROP INDEX IF EXISTS idx_cards_updated;
DROP INDEX IF EXISTS idx_cards_status_view_active;
DROP INDEX IF EXISTS idx_cards_schedule_effective_active;
CREATE INDEX IF NOT EXISTS idx_cards_parent_board_order ON workspace_items(parent_id, board_id, sort, id);
CREATE INDEX IF NOT EXISTS idx_cards_rule_children ON workspace_items(generated_by_rule_id,id)
  WHERE generated_by_rule_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cards_updated_order ON workspace_items(updated_at DESC,id);
CREATE INDEX IF NOT EXISTS idx_cards_scheduled_order ON workspace_items(
  CASE WHEN repeat_instance=1 THEN COALESCE(trigger_at,available_at,due_at) ELSE COALESCE(available_at,due_at) END DESC,id)
  WHERE deleted_at IS NULL AND lifecycle_status='normal' AND note_archived_at IS NULL
    AND status<>'deleted' AND card_type='task' AND is_directory=0
    AND CASE WHEN repeat_instance=1 THEN COALESCE(trigger_at,available_at,due_at) ELSE COALESCE(available_at,due_at) END IS NOT NULL;
`

export function ensureCardIndexes(db: DatabaseSync): void {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name='workspace_items' AND name IN ('idx_cards_scheduled_order','idx_cards_updated_order','idx_cards_parent_board_order','idx_cards_rule_children') GROUP BY tbl_name HAVING count(*)=4").get()) return
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(cardIndexesSQL)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
