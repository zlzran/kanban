WITH RECURSIVE bound_roots AS (
      SELECT task.id AS root_id, task.id, task.source_note_id AS note_id, task.status, task.due_at
      FROM cards note /*note_index*/
      CROSS JOIN cards task ON task.source_note_id = note.id
      WHERE note.board_id = ? AND note.id NOT GLOB 'ys-home-v1:*' AND (note.card_type = 'note' OR note.kind = 'note')
        AND task.source_note_missing = 0
        AND task.deleted_at IS NULL AND task.lifecycle_status = 'normal'
        AND task.status <> 'deleted' AND task.note_archived_at IS NULL
        AND note.deleted_at IS NULL AND note.lifecycle_status = 'normal'
        AND note.status <> 'deleted' AND note.note_archived_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM cards parent
          WHERE parent.id = task.parent_id AND parent.source_note_id = task.source_note_id
            AND parent.source_note_missing = 0 AND parent.deleted_at IS NULL
            AND parent.lifecycle_status = 'normal' AND parent.status <> 'deleted'
            AND parent.note_archived_at IS NULL
        )
    ), branch(root_id, id, note_id, status, due_at, path) AS (
      SELECT root_id, id, note_id, status, due_at, ',' || id || ',' FROM bound_roots
      UNION ALL
      SELECT branch.root_id, child.id, branch.note_id, child.status, child.due_at, branch.path || child.id || ','
      FROM branch JOIN cards child ON child.parent_id = branch.id
      WHERE child.deleted_at IS NULL AND child.lifecycle_status = 'normal'
        AND child.status <> 'deleted' AND child.note_archived_at IS NULL
        AND instr(branch.path, ',' || child.id || ',') = 0
    ), members AS (
      SELECT root_id, id, note_id, status, due_at FROM branch
      /*compact_leaves*/
    )
    SELECT note.id AS note_id, note.board_id, note.title, note.title_auto_generated,
      COUNT(DISTINCT branch.root_id) AS direct_child_count,
      COUNT(DISTINCT branch.id) AS descendant_count,
      COUNT(DISTINCT CASE WHEN branch.status = 'done' THEN branch.id END) AS completed_count,
      COUNT(DISTINCT CASE WHEN branch.status NOT IN ('done','abandoned','deleted')
        AND branch.due_at IS NOT NULL AND branch.due_at < ? THEN branch.id END) AS overdue_count
    FROM members branch
    CROSS JOIN cards note ON note.id = branch.note_id
    GROUP BY note.id, note.board_id, note.title, note.title_auto_generated, note.sort
    HAVING COUNT(DISTINCT CASE WHEN branch.status NOT IN ('done','abandoned','deleted') THEN branch.id END) > 0
    ORDER BY note.sort, note.id
