import { useEffect, useState, useCallback } from 'react'
import { DownOutlined, RightOutlined } from '../../components/icons/Glyph'
import { formatLocalized } from '../../contexts/LanguageContext'
import { loadTagFolds, saveTagFolds } from '../../platform/tagFolds'

type Folds = Awaited<ReturnType<typeof loadTagFolds>>
export function useTagFolds(enabled = true,scope='tag-folds',recent=false) {
  const changed='yishankanban:'+scope
  const [folds, setFolds] = useState<Folds>()
  useEffect(() => {
    if (!enabled) return
    let revision = 0
    const read = () => {
      const request = ++revision
      setFolds(undefined)
      void loadTagFolds(scope).then(value => {
        if (revision === request) setFolds(value)
      }).catch(() => { if (revision === request) setFolds({ key: '', ids: new Set() }) })
    }
    const update = (e: Event) => {
      const value = (e as CustomEvent<Folds>).detail
      setFolds(previous => previous?.key === value.key ? value : previous)
    }
    read()
    window.addEventListener(changed, update)
    window.addEventListener('yishankanban:workspace-switched', read)
    return () => {
      revision++
      window.removeEventListener(changed, update)
      window.removeEventListener('yishankanban:workspace-switched', read)
    }
  }, [enabled,scope,changed])
  function toggle(id: string) {
    if (!folds) return
    const ids = recent ? new Set([id,...Array.from(folds.ids).filter(x=>x!==id)].slice(0,6)) : new Set(folds.ids)
    if (!recent && !ids.delete(id)) ids.add(id)
    if (folds.key) saveTagFolds(folds.key, ids)
    window.dispatchEvent(new CustomEvent(changed, { detail: { key: folds.key, ids } }))
  }
  const folded=useCallback((id:string)=>folds?.ids.has(id)??false,[folds])
  return { ids:Array.from(folds?.ids??[]), folded, toggle, ready: Boolean(folds) }
}

export function TagDisclosure({ title, folded, toggle, ready }: {
  title: string; folded: boolean; toggle: () => void; ready: boolean
}) {
  return <button type="button" className="tag-disclosure" disabled={!ready} aria-expanded={!folded}
    aria-label={folded ? formatLocalized('展开“{name}”', 'Expand “{name}”', { name: title })
      : formatLocalized('折叠“{name}”', 'Collapse “{name}”', { name: title })}
    onClick={event => { event.stopPropagation(); toggle() }}>
    {folded ? <RightOutlined /> : <DownOutlined />}
  </button>
}
