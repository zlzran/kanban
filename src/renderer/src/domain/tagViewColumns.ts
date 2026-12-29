import type { CardTag } from '../../../shared/types'

// Resolve each descendant once per view. A card can appear in several columns,
// but two descendants of the same value must only count once in that column.
export function tagViewColumns(projectId: string, categoryIds: string[], tags: CardTag[]) {
  const byId = new Map(tags.map(tag => [tag.id, tag]))
  const children = new Map<string, CardTag[]>()
  for (const tag of tags) {
    if (!tag.parentId) continue
    const siblings = children.get(tag.parentId) ?? []
    siblings.push(tag)
    children.set(tag.parentId, siblings)
  }
  const dimensions = categoryIds.flatMap(id => {
    const category = byId.get(id)
    const values = children.get(id)
    if (!category || !values?.length) return []
    values.sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const lookup = new Map<string, CardTag>()
    for (const value of values) {
      const stack = [value]
      while (stack.length) {
        const tag = stack.pop()!
        if (lookup.has(tag.id)) continue
        lookup.set(tag.id, value)
        for (const child of children.get(tag.id) ?? []) stack.push(child)
      }
    }
    return [{ category, values: [null, ...values], lookup }]
  })
  if (!dimensions.length || dimensions.length !== categoryIds.length) return null
  const product = (choices: (CardTag | null)[][]) => choices.reduce<(CardTag | null)[][]>((rows, values) =>
    rows.flatMap(row => values.map(value => [...row, value])), [[]])
  const boardId = (row: (CardTag | null)[]) => {
    const prefix = `__tag_view__:${projectId}:`
    if (row.length === 1) return prefix + (row[0]?.id || 'unassigned')
    return prefix + 'combo:' + row.map(tag => encodeURIComponent(tag?.id || 'unassigned')).join('|')
  }
  const matchingIds = (ids: string[]) => product(dimensions.map(({ lookup }) => {
    const matches = new Set<CardTag>()
    for (const id of ids) {
      const value = lookup.get(id)
      if (value) matches.add(value)
    }
    return matches.size ? [...matches] : [null]
  })).map(boardId)
  const columns = product(dimensions.map(d => d.values)).map(values => ({ values, id: boardId(values) }))
  return { dimensions, columns, matchingIds }
}
