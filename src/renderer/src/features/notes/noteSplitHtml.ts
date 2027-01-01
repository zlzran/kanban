import { renderNoteMarkdownPreview } from '../../../../shared/utils/noteMarkdown'

// Pass only inert fragment identifiers through the Markdown sanitizer. Rehydrate
// verified attachment names and internal reference targets, never arbitrary URLs.
export function noteSplitHtml(markdown: string): string {
  const safe = markdown
    .replace(/\(yishankanban-attachment:\/\/image\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))\)/g, '(#ys-image/$1)')
    .replace(/\(yishankanban-(?:ref|embed):\/\/(note|note_block|card)\//g, '(#ys-link/$1/')
  return renderNoteMarkdownPreview(safe).replace(/<img src="([^"]*)"/g, (_, src: string) => {
    const image = /^#ys-image\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))$/.exec(src)
    return image ? '<img src="yishankanban-attachment://image/' + image[1] + '"' : '<img'
  })
}
