export type TagPreset = {name:string; ids:string[]; mode:string; descendants:boolean}

export async function loadTagPresets() {
  const {workspaceId, workspaceDirectory} = await window.api.getDatabaseInfo()
  const key = 'tag-presets:' + JSON.stringify([workspaceDirectory,workspaceId])
  const items: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
  if (!Array.isArray(items) || !items.every(p => p && typeof p.name === 'string' && typeof p.descendants === 'boolean'
    && Array.isArray(p.ids) && p.ids.every((id:unknown)=>typeof id==='string' && id)
    && new Set(p.ids).size===p.ids.length && (p.mode==='none' ? !p.ids.length :
      ['any','all','exclude'].includes(p.mode) && p.ids.length>0 && p.ids.length<=32))) throw Error()
  return {key, items:items as TagPreset[]}
}

export function saveTagPresets(key:string, items:TagPreset[]) {
  localStorage.setItem(key,JSON.stringify(items))
}
