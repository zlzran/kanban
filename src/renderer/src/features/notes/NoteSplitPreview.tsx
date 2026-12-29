import { useMemo } from 'react'
import { noteSplitHtml } from './noteSplitHtml'
import { navigateToReference } from './referenceNavigation'

export function NoteSplitPreview({ markdown }: { markdown: string }): React.JSX.Element {
  const html = useMemo(() => noteSplitHtml(markdown), [markdown])
  return <div className="note-card-markdown" onClick={event => {
    const link = (event.target as Element).closest('a')
    if (!link) return
    event.preventDefault()
    const match = /^#ys-link\/(note|note_block|card)\/(.+)$/.exec(link.getAttribute('href') || '')
    if (!match) return
    const kind = match[1]
    if (kind !== 'note' && kind !== 'note_block' && kind !== 'card') return
    try { navigateToReference({ targetType: kind, targetId: decodeURIComponent(match[2]) }) }
    catch { /* A malformed percent escape is not a valid reference. */ }
  }} dangerouslySetInnerHTML={{ __html: html }} />
}
