import type { DatabaseSync } from 'node:sqlite'

// Batch/history writes and incoming changes must obey the same constraints
// as the versioned Kernel. Missing remote parents can arrive in a later pack.
export function tagParentIssue(db: DatabaseSync, id: string, parent: unknown, remote = false): 'missing' | 'invalid' | null {
  if (parent === null) return null
  if (typeof parent !== 'string' || !parent) return 'invalid'
  const seen = new Set([id])
  const read = db.prepare('SELECT parent_id, deleted_at FROM tags WHERE id=?')
  let next: string | null = parent
  while (next !== null) {
    if (seen.has(next) || seen.size >= 3) return 'invalid'
    seen.add(next)
    const row = read.get(next)
    if (!row) return 'missing'
    if (!remote && row.deleted_at !== null) return 'invalid'
    next = row.parent_id as string | null
  }
  const tooDeep = db.prepare(`WITH RECURSIVE branch(id,level) AS (
    SELECT ?,? UNION ALL SELECT t.id,b.level+1 FROM tags t JOIN branch b ON t.parent_id=b.id WHERE b.level<=3
  ) SELECT 1 FROM branch WHERE level>3 LIMIT 1`).get(id, seen.size)
  return tooDeep ? 'invalid' : null
}
