import { useMemo } from 'react'
import { renderNoteMarkdownPreview } from '../../../../shared/utils/noteMarkdown'

export interface NoteMarkdownPreviewProps {
  markdown: string
}

export function NoteMarkdownPreview({ markdown }: NoteMarkdownPreviewProps): React.JSX.Element {
  const html = useMemo(() => renderNoteMarkdownPreview(markdown), [markdown])
  return <div className="note-card-markdown" dangerouslySetInnerHTML={{ __html: html }} />
}

export default NoteMarkdownPreview
