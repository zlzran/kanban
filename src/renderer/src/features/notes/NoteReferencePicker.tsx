import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/core'
import type { NoteReferenceTarget } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'

const recentReferenceTargets: NoteReferenceTarget[] = []
const ALL_TARGET_TYPES: NoteReferenceTarget['targetType'][] = ['note', 'note_block', 'card']

export function NoteReferencePicker({ editor, anchor, onClose, onSelect, targetTypes, createLabel, onCreate }: {
  editor?: Editor
  anchor: DOMRect
  onClose: () => void
  onSelect?: (target: NoteReferenceTarget) => void
  targetTypes?: NoteReferenceTarget['targetType'][]
  createLabel?: string
  onCreate?: (title: string) => NoteReferenceTarget | null | Promise<NoteReferenceTarget | null>
}): React.JSX.Element {
  const rootRef = useRef<HTMLElement | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<NoteReferenceTarget[]>([])
  const [loading, setLoading] = useState(false)
  const [enabledTypes, setEnabledTypes] = useState<NoteReferenceTarget['targetType'][]>(targetTypes?.length ? targetTypes : ALL_TARGET_TYPES)
  const [recentVersion, setRecentVersion] = useState(0)

  useEffect(() => {
    const close = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', close, true)
    return () => window.removeEventListener('pointerdown', close, true)
  }, [onClose])

  useEffect(() => {
    let active = true
    const load = (): void => {
      recentReferenceTargets.splice(0)
      setRecentVersion((value) => value + 1)
      void workspaceRepository.loadRecentNoteReferences().then((targets) => {
        if (!active) return
        recentReferenceTargets.splice(0, recentReferenceTargets.length, ...targets)
        setRecentVersion((value) => value + 1)
      }).catch((error) => console.error('Failed to load recent note references', error))
    }
    load()
    window.addEventListener('yishankanban:workspace-switched', load)
    return () => { active = false; window.removeEventListener('yishankanban:workspace-switched', load) }
  }, [])

  useEffect(() => {
    if (!query.trim()) { setResults([]); setLoading(false); return }
    let active = true
    setLoading(true)
    const timer = window.setTimeout(() => {
      void workspaceRepository.searchNoteReferenceTargets(query, 16).then((values) => {
        if (active) setResults(values.filter((value) => enabledTypes.includes(value.targetType)))
      }).finally(() => { if (active) setLoading(false) })
    }, 160)
    return () => { active = false; window.clearTimeout(timer) }
  }, [enabledTypes, query])

  const insert = (target: NoteReferenceTarget, mode: 'inline' | 'embed'): void => {
    const existing = recentReferenceTargets.findIndex((value) => value.targetType === target.targetType && value.targetId === target.targetId)
    if (existing >= 0) recentReferenceTargets.splice(existing, 1)
    recentReferenceTargets.unshift(target)
    recentReferenceTargets.splice(8)
    setRecentVersion((value) => value + 1)
    void workspaceRepository.saveRecentNoteReferences([...recentReferenceTargets])
      .catch((error) => console.error('Failed to save recent note references', error))
    if (onSelect) onSelect(target)
    else if (mode === 'embed') editor?.chain().focus().insertContent({
      type: 'entityReferenceEmbed', attrs: { targetType: target.targetType, targetId: target.targetId, label: target.preview || target.title }
    }).run()
    else editor?.chain().focus().insertContent([
        { type: 'entityReference', attrs: { targetType: target.targetType, targetId: target.targetId, noteId: target.noteId, label: target.preview || target.title } },
        { type: 'text', text: ' ' }
      ]).run()
    onClose()
  }

  const left = Math.min(anchor.left, window.innerWidth - 410)
  const top = Math.min(anchor.bottom + 5, window.innerHeight - 390)
  const visibleResults = query.trim() ? results : recentReferenceTargets.filter((target) => enabledTypes.includes(target.targetType))
  return createPortal(<section ref={rootRef} className="note-reference-picker app-floating-menu" role="dialog"
    aria-label={localize('插入引用', 'Insert reference')} style={{ left: Math.max(8, left), top: Math.max(8, top) }}>
    <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}
      placeholder={localize('搜索笔记、内容块或任务…', 'Search notes, blocks, or tasks…')} />
    {!targetTypes?.length && <div className="note-reference-type-filter" aria-label={localize('引用类型', 'Reference types')}>
      {ALL_TARGET_TYPES.map((type) => <button type="button" key={type} className={enabledTypes.includes(type) ? 'active' : ''}
        onClick={() => setEnabledTypes((current) => current.includes(type)
          ? current.length === 1 ? current : current.filter((value) => value !== type)
          : [...current, type])}>{type === 'note' ? localize('笔记', 'Notes') : type === 'note_block' ? localize('内容块', 'Blocks') : localize('任务', 'Tasks')}</button>)}
    </div>}
    {onCreate && <button type="button" className="note-reference-create" onClick={() => {
      void Promise.resolve(onCreate(query.trim())).then((target) => { if (target) insert(target, 'inline') })
        .catch((error) => console.error('Failed to create referenced note', error))
    }}>
      ＋ {createLabel || localize('新建', 'Create')}{query.trim() ? ` “${query.trim()}”` : ''}
    </button>}
    <div className="note-reference-results">
      {!query.trim() && visibleResults.length > 0 && <small className="note-reference-recent-label">{localize('最近引用', 'Recent references')}</small>}
      {loading && <span>{localize('正在搜索…', 'Searching…')}</span>}
      {!loading && query.trim() && results.length === 0 && <span>{localize('没有匹配的内容', 'No matching content')}</span>}
      {!loading && query.trim() === '' && visibleResults.length === 0 && <span>{localize('输入关键词搜索引用', 'Type to search references')}</span>}
      {visibleResults.map((target) => <div className="note-reference-result" key={`${target.targetType}:${target.targetId}:${recentVersion}`}>
        <small>{target.targetType === 'note_block' ? localize('内容块', 'Block') : target.targetType === 'note' ? localize('笔记', 'Note') : localize('任务', 'Task')}</small>
        <div><strong>{target.title}</strong>{target.path && <p className="note-reference-path">{target.path}</p>}{target.preview && <p>{target.preview}</p>}</div>
        <div className="note-reference-result-actions">
          <button type="button" onClick={() => insert(target, 'inline')}>{localize('引用', 'Reference')}</button>
          {!onSelect && <button type="button" onClick={() => insert(target, 'embed')}>{localize('嵌入', 'Embed')}</button>}
        </div>
      </div>)}
    </div>
  </section>, document.body)
}
