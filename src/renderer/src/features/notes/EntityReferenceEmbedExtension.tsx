import { mergeAttributes, Node } from '@tiptap/core'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReferenceTargetLocation } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { navigateToReference } from './referenceNavigation'
import { NoteReferencePicker } from './NoteReferencePicker'

function EntityReferenceEmbedView({ node, selected, updateAttributes, deleteNode }: NodeViewProps): React.JSX.Element {
  const targetType = node.attrs.targetType as 'note' | 'note_block' | 'card'
  const targetId = String(node.attrs.targetId || '')
  const [location, setLocation] = useState<ReferenceTargetLocation | null>(null)
  const [loaded, setLoaded] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [repairAnchor, setRepairAnchor] = useState<DOMRect | null>(null)
  const load = useCallback(() => {
    void workspaceRepository.resolveReferenceTarget(targetType, targetId).then((value) => {
      setLocation(value)
      setLoaded(true)
    }).catch(() => setLoaded(true))
  }, [targetId, targetType])

  useEffect(() => {
    load()
    window.addEventListener('yishankanban:reference-relations-changed', load)
    window.addEventListener('focus', load)
    return () => {
      window.removeEventListener('yishankanban:reference-relations-changed', load)
      window.removeEventListener('focus', load)
    }
  }, [load])

  useEffect(() => {
    const refreshTarget = (event: Event): void => {
      const changes = (event as CustomEvent<import('../../../../shared/types').RemoteEntityChange[]>).detail || []
      const targetCardId = targetType === 'note_block' ? location?.cardId : targetId
      if (targetCardId && changes.some((change) => (change.entityType === 'card' || change.entityType === 'note_document') && change.entityId === targetCardId)) load()
    }
    window.addEventListener('yishankanban:entities-changed', refreshTarget)
    return () => window.removeEventListener('yishankanban:entities-changed', refreshTarget)
  }, [load, location?.cardId, targetId, targetType])

  return <NodeViewWrapper ref={rootRef} className={`note-reference-embed${selected ? ' selected' : ''}`} data-id={node.attrs.id || undefined} data-target-type={targetType} data-target-id={targetId}>
    <button type="button" onClick={() => navigateToReference({ targetType, targetId })}
      aria-label={localize('打开引用来源', 'Open reference source')}>
      <header><span>↗</span><small>{targetType === 'note_block' ? localize('嵌入内容块', 'Embedded block')
        : targetType === 'note' ? localize('嵌入笔记', 'Embedded note') : localize('嵌入任务', 'Embedded task')}</small></header>
      {!loaded && <p>{localize('正在加载…', 'Loading…')}</p>}
      {loaded && !location && <p>{localize('引用目标不可用', 'Reference unavailable')}</p>}
      {location && <><strong>{location.title || localize('未命名', 'Untitled')}</strong>
        {location.path && <small className="note-reference-preview-path">{location.path}</small>}
        <p>{location.content || localize('暂无内容', 'No content')}</p></>}
    </button>
    {loaded && !location && <div className="note-reference-embed-repair">
      <button type="button" onClick={() => { const rect = rootRef.current?.getBoundingClientRect(); if (rect) setRepairAnchor(rect) }}>
        {localize('重新绑定…', 'Rebind…')}
      </button>
      <button type="button" className="danger" onClick={deleteNode}>{localize('移除引用', 'Remove reference')}</button>
    </div>}
    {repairAnchor && <NoteReferencePicker anchor={repairAnchor} onClose={() => setRepairAnchor(null)} onSelect={(target) => {
      updateAttributes({ targetType: target.targetType, targetId: target.targetId, label: target.preview || target.title })
      setRepairAnchor(null)
    }} />}
  </NodeViewWrapper>
}

export const EntityReferenceEmbedExtension = Node.create({
  name: 'entityReferenceEmbed',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      id: { default: null },
      targetType: { default: 'note_block', parseHTML: (element) => element.getAttribute('data-target-type') || 'note_block' },
      targetId: { default: '', parseHTML: (element) => element.getAttribute('data-target-id') || '' },
      label: { default: '', parseHTML: (element) => element.getAttribute('data-label') || '' }
    }
  },
  parseHTML() { return [{ tag: 'div[data-yishankanban-reference-embed]' }] },
  renderHTML({ node, HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, {
      'data-yishankanban-reference-embed': '',
      'data-target-type': node.attrs.targetType,
      'data-target-id': node.attrs.targetId,
      'data-label': node.attrs.label || ''
    })]
  },
  addNodeView() { return ReactNodeViewRenderer(EntityReferenceEmbedView) },
  markdownName: 'entityReferenceEmbed',
  renderMarkdown(node) {
    const label = String(node.attrs?.label || node.attrs?.targetId || '嵌入引用').replaceAll(']', '\\]')
    const type = String(node.attrs?.targetType || 'note_block')
    const id = encodeURIComponent(String(node.attrs?.targetId || ''))
    return `[${label}](yishankanban-embed://${type}/${id})`
  }
} as Parameters<typeof Node.create>[0] & {
  markdownName: string
  renderMarkdown: (node: { attrs?: Record<string, unknown> }) => string
})
