import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'

function normalizeMarkdownBreaks(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g)
    .map((segment, index) => index % 2 === 0 ? segment.replace(/<br\s*\/?>/gi, '  \n') : segment)
    .join('')
}

function normalizeLegacyTaskProjection(markdown: string): string {
  // Older/block-nested projections can place an otherwise empty task marker
  // in one paragraph and its text in the next (`- [x]\n\ntext`). GFM treats
  // that as a literal "[x]" bullet. Join only marker-only list rows to their
  // immediately following paragraph for a faithful read-only preview.
  return markdown.replace(
    /^(\s*[-+*]\s+\[[ xX]\])[ \t]*\r?\n[ \t]*\r?\n(?=\s*\S)/gm,
    '$1\n  '
  )
}

/** Lightweight, non-editable rendering for paged note-card surfaces. */
export function renderNoteMarkdownPreview(markdown: string): string {
  return micromark(normalizeLegacyTaskProjection(normalizeMarkdownBreaks(markdown)), {
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()]
  }).replace(
    /<img([^>]*?)alt="(0\.25|0\.50|0\.75|1\.00)"([^>]*)>/g,
    (_source, before: string, ratio: string, after: string) => `<img${before}alt="" data-note-width="${Math.round(Number(ratio) * 100)}"${after}>`
  )
}
