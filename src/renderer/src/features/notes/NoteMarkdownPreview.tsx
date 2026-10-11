import { useMemo } from 'react'
import { micromark } from 'micromark'

export interface NoteMarkdownPreviewProps {
  markdown: string
}

function normalizeMarkdownBreaks(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g)
    .map((segment, index) => index % 2 === 0 ? segment.replace(/<br\s*\/?>/gi, '  \n') : segment)
    .join('')
}

export function NoteMarkdownPreview({ markdown }: NoteMarkdownPreviewProps): React.JSX.Element {
  const html = useMemo(() => micromark(normalizeMarkdownBreaks(markdown)).replace(
    /<img([^>]*?)alt="(0\.25|0\.50|0\.75|1\.00)"([^>]*)>/g,
    (_source, before: string, ratio: string, after: string) => `<img${before}alt="" data-note-width="${Math.round(Number(ratio) * 100)}"${after}>`
  ), [markdown])
  return <div className="note-card-markdown" dangerouslySetInnerHTML={{ __html: html }} />
}

export default NoteMarkdownPreview
