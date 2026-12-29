import { pinyin } from 'pinyin-pro'
import type { Tag } from '../../../shared/types'

// A missing/deleted parent changes only the projection. Keep stored edges for restore.
export function visibleTagTree(tags: Tag[]): Tag[] {
  const active = tags.filter(t => !t.deletedAt)
  const byId = new Map(active.map(t => [t.id, t]))
  const roots = new Set<string>()
  const visited = new Set<string>()
  for (const tag of active) {
    const chain = new Map<string, number>()
    let current: Tag | undefined = tag
    while (current && !visited.has(current.id)) {
      const start = chain.get(current.id)
      if (start !== undefined) {
        roots.add([...chain.keys()].slice(start).sort()[0])
        break
      }
      chain.set(current.id, chain.size)
      if (current.parentId && !byId.has(current.parentId)) roots.add(current.id)
      current = current.parentId ? byId.get(current.parentId) : undefined
    }
    for (const key of chain.keys()) visited.add(key)
  }
  return active.map(tag => roots.has(tag.id) ? { ...tag, parentId: null } : tag)
    .sort((a,b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function tagPath(tag: Tag, byId: Map<string, Tag>): string {
  const seen = new Set<string>()
  const titles: string[] = []
  let item: Tag | undefined = tag
  while (item && !seen.has(item.id)) {
    seen.add(item.id)
    titles.unshift(item.title)
    item = item.parentId ? byId.get(item.parentId) : undefined
  }
  return titles.join(' / ')
}

const romanized = new WeakMap<Tag,{path:string;roman:string}>()
function fuzzyTag(tag:Tag, path:string, query:string) {
  if(path.includes(query)) return true
  const match=(value:string)=>{
    let i=0
    for(const ch of value) if(ch===query[i] && ++i===query.length)return true
    return false
  }
  if(match(path))return true
  if(!/^[a-z0-9 ]+$/.test(query))return false
  let cached=romanized.get(tag)
  if(cached?.path!==path){
    cached={path,roman:pinyin(path,{toneType:'none'}).toLowerCase()}
    romanized.set(tag,cached)
  }
  return match(cached.roman)
}

export function matchingTags(tags: Tag[], byId: Map<string, Tag>, input: string): Set<string> | null {
  const query = input.trim().toLocaleLowerCase('zh-CN')
  if (!query) return null
  const visible = new Set<string>()
  for (const tag of tags) {
    if (!fuzzyTag(tag,tagPath(tag, byId).toLocaleLowerCase('zh-CN'),query)) continue
    let current: Tag | undefined = tag
    while (current && !visible.has(current.id)) {
      visible.add(current.id)
      current = current.parentId ? byId.get(current.parentId) : undefined
    }
  }
  return visible
}
