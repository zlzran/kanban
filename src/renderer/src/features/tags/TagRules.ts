import { createContext } from 'react'
import type { CardTag } from '../../../../shared/types'

export const TagRules = createContext<{
  visit?: (id:string)=>void
  manage?: (tag:CardTag,target:CardTag|undefined,branch:string[])=>Promise<boolean>
  prefs: Record<string,string>
  save?: (id:string, value:string) => Promise<void>
  create?: (name:string, parent:string|null) => Promise<string|null>
}>({ prefs: {} })

export function rootOf(id:string, tags:CardTag[]):string {
  const seen = new Set<string>()
  while (!seen.has(id)) {
    seen.add(id)
    const parent = tags.find(t => t.id === id)?.parentId
    if (!parent) break
    id = parent
  }
  return id
}

export function addChoice(ids:string[], id:string, tags:CardTag[], prefs:Record<string,string>):string[] {
  const root = rootOf(id,tags)
  const single = prefs[root]?.endsWith('|1')
  return [...ids.filter(other => other !== id && (!single || rootOf(other,tags) !== root)), id]
}
