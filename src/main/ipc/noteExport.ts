import { BrowserWindow, dialog } from 'electron'
import { mkdir, mkdtemp, readFile, writeFile, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { resolveNoteImage } from '../storage/databaseManager'
import { currentDatabase } from '../storage/connection'
import type { StoredNoteDocument } from '../../shared/types'
import { noteLibrary, imageNames } from '../storage/noteLibrary'
import { scopeProjectIds } from '../privacy/projectPrivacy'
import type { NoteExport } from '../../shared/noteLibrary'
import { renderNoteMarkdownPreview } from '../../shared/utils/noteMarkdown'

export async function exportNotes({ projectId, ids, format }: NoteExport, loadNoteDocument: (id: string) => Promise<StoredNoteDocument>): Promise<number | null> {
  const db = currentDatabase()
  if (!['md', 'html', 'pdf'].includes(format) || !Array.isArray(ids) || !ids.length)
    throw new Error('Invalid export')
  const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
  if (result.canceled) return null
  function check(): void {
    if (db !== currentDatabase() || !scopeProjectIds([projectId]).includes(projectId))
      throw new Error('Unavailable')
  }
  check()
  const catalog = new Map(noteLibrary({ projectId, mode: 'index' }).map((x) => [x.id, x]))
  const root = await mkdtemp(join(result.filePaths[0], 'Notes-'))
  const assets = join(root, 'assets')
  await mkdir(assets)
  const copied = new Set<string>()
  const missing = new Set<string>()
  for (const [i, id] of ids.entries()) {
    check()
    const entry = catalog.get(id)
    if (entry?.kind !== 'note') throw new Error('Unavailable')
    const note = await loadNoteDocument(id)
    check()
    const name = join(
      root,
      String(i + 1).padStart(3, '0') +
        '-' +
        entry.title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 55) +
        '.' +
        format
    )
    const embedded = new Map<string, string>()
    let markdown = note.markdownProjection
    for (const image of imageNames(JSON.stringify(note.document) + '\n' + markdown)) {
      check()
      const path = resolveNoteImage(image)
      if (!path || !(await lstat(path).catch(() => null))?.isFile()) {
        missing.add(image)
        continue
      }
      const data = await readFile(path)
      if (!image.startsWith(createHash('sha256').update(data).digest('hex') + '.')) {
        missing.add(image)
        continue
      }
      if (!copied.has(image)) await writeFile(join(assets, image), data, { flag: 'wx' })
      copied.add(image)
      const src = 'assets/' + image
      if (format === 'pdf') {
        const ext = image.split('.')[1]
        embedded.set(src, 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,' + data.toString('base64'))
      }
      markdown = markdown.replaceAll('yishankanban-attachment://image/' + image, src)
    }
    if (format === 'md') {
      await writeFile(name, markdown, { flag: 'wx' })
      continue
    }
    const title = entry.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    // Markdown sanitization intentionally strips data URLs. Only substitute verified local images afterwards.
    const body = renderNoteMarkdownPreview(markdown).replace(/<img src="([^"]+)"/g,
      (original, src: string) => embedded.has(src) ? '<img src="' + embedded.get(src) + '"' : original)
    const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src ${format === 'pdf' ? 'data:' : "'self'"}"><title>${title}</title><style>body{font:16px/1.7 system-ui;max-width:800px;margin:2em auto;overflow-wrap:anywhere}img{max-width:100%}pre{white-space:pre-wrap}td,th{border:1px solid #aaa;padding:5px}</style><h1>${title}</h1>${body}`
    if (format === 'html') await writeFile(name, html, { flag: 'wx' })
    else {
      const win = new BrowserWindow({
        show: false,
        webPreferences: { sandbox: true, javascript: false, nodeIntegration: false }
      })
      try {
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
        await writeFile(name, await win.webContents.printToPDF({ printBackground: true }), { flag: 'wx' })
      } finally {
        win.destroy()
      }
    }
  }
  return missing.size
}
