import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/core'
import type { NoteReferenceTarget } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'

export function NoteReferencePicker({ editor, anchor, onClose, onSelect, targetTypes, createLabel, onCreate }: {
  editor?: Editor
  anchor: DOMRect
  onClose: () => void
  onSelect?: (target: NoteReferenceTarget) => void
  targetTypes?: NoteReferenceTarget['targetType'][]
  createLabel?: string
  onCreate?: () => void
}): React.JSX.Element {
  const rootRef = useRef<HTMLElement | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<NoteReferenceTarget[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const close = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) onClose()
    }
    window.addEventListener('pointerdown', close, true)
    return () => window.removeEventListener('pointerdown', close, true)
  }, [onClose])

  useEffect(() => {
    if (!query.trim()) { setResults([]); setLoading(false); return }
    let active = true
    setLoading(true)
    const timer = window.setTimeout(() => {
      void workspaceRepository.searchNoteReferenceTargets(query, 16).then((values) => {
        if (active) setResults(targetTypes?.length ? values.filter((value) => targetTypes.includes(value.targetType)) : values)
      }).finally(() => { if (active) setLoading(false) })
    }, 160)
    return () => { active = false; window.clearTimeout(timer) }
  }, [query, targetTypes])

  const insert = (target: NoteReferenceTarget, mode: 'inline' | 'embed'): void => {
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
  return createPortal(<section ref={rootRef} className="note-reference-picker app-floating-menu" role="dialog"
    aria-label={localize('插入引用', 'Insert reference')} style={{ left: Math.max(8, left), top: Math.max(8, top) }}>
    <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}
      placeholder={localize('搜索笔记、内容块或任务…', 'Search notes, blocks, or tasks…')} />
    {onCreate && <button type="button" className="note-reference-create" onClick={() => { onCreate(); onClose() }}>
      ＋ {createLabel || localize('新建', 'Create')}
    </button>}
    <div className="note-reference-results">
      {loading && <span>{localize('正在搜索…', 'Searching…')}</span>}
      {!loading && query.trim() && results.length === 0 && <span>{localize('没有匹配的内容', 'No matching content')}</span>}
      {results.map((target) => <div className="note-reference-result" key={`${target.targetType}:${target.targetId}`}>
        <small>{target.targetType === 'note_block' ? localize('内容块', 'Block') : target.targetType === 'note' ? localize('笔记', 'Note') : localize('任务', 'Task')}</small>
        <div><strong>{target.title}</strong>{target.preview && <p>{target.preview}</p>}</div>
        <div className="note-reference-result-actions">
          <button type="button" onClick={() => insert(target, 'inline')}>{localize('引用', 'Reference')}</button>
          {!onSelect && <button type="button" onClick={() => insert(target, 'embed')}>{localize('嵌入', 'Embed')}</button>}
        </div>
      </div>)}
    </div>
  </section>, document.body)
}
