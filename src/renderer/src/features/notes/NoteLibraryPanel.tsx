import { FileTextOutlined, FolderOutlined } from '../../components/icons/Glyph'
import { useEffect, useState } from 'react'
import type { LibraryEntry, NoteExport } from '../../../../shared/noteLibrary'
import type { EntityBacklink } from '../../../../shared/types'
import { localize as t, localizeGeneratedName, localizeLocationPath } from '../../contexts/LanguageContext'
import { flushNoteDraft as flush, workspaceRepository as repo } from '../../platform/electronWorkspaceRepository'
import {
  editorTools,
  emptyFields,
  importMarkdown,
  linkMention,
  readFields,
  type Fields,
  type Property
} from './noteTools'
import { navigateToReference, requestBlockReveal } from './referenceNavigation'
import type { Panel } from './NoteWorkbench'

const list = (v: string) => [
  ...new Set(
    v
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean)
  )
]
type Props = {
  projectId: string
  id: string
  title: string
  boardId: string
  parentId: string | null
  panel: Panel
  open: (id: string) => void
}
export default function Library({ projectId, id, title, boardId, parentId, panel, open }: Props) {
  const [rows, setRows] = useState<LibraryEntry[]>([])
  const [links, setLinks] = useState<EntityBacklink[]>([])
  const [fields, setFields] = useState<Fields>(emptyFields)
  const [scope, setScope] = useState('one')
  const [status, setStatus] = useState('…')
  const [busy, setBusy] = useState(false)
  const [refresh, refreshNow] = useState(0)
  const [limit, setLimit] = useState(40)
  const [type, setType] = useState<Property['type']>('text')
  const error = t('操作未完成，请检查笔记保存状态后重试。', 'Check the note save status and try again.')
  useEffect(() => {
    let active = true
    void (async () => {
      if (id) await flush(id)
      if (!active) return
      const items = await repo.noteLibrary({
        projectId,
        mode: panel === 'files' ? 'assets' : panel === 'fields' ? 'index' : 'search'
      })
      if (!active) return
      setRows(items)
      if (id && panel === 'fields') {
        const raw = editorTools(id).fields()
        const values = readFields(raw)
        if (raw != null && values === emptyFields) throw new Error('Unsupported properties')
        setFields(values)
      }
      if (panel === 'links') {
        const incoming = await repo.loadEntityBacklinks('note', id)
        if (active) setLinks(incoming)
      }
      if (active) setStatus('')
    })().catch(() => {
      if (active) setStatus(error)
    })
    return () => {
      active = false
    }
  }, [id, projectId, panel, refresh])
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setStatus('…')
    try {
      await action()
    } catch {
      setStatus(error)
    } finally {
      setBusy(false)
    }
  }
  function update(next: Fields) {
    try {
      editorTools(id).update(next)
      setFields(next)
      setStatus('')
    } catch {
      setStatus(error)
    }
  }
  const notes = rows.filter((x) => x.kind === 'note')
  const map = new Map(rows.map((r) => [r.id, r]))
  function under(row: LibraryEntry, ancestor: string) {
    for (let p = row.parentId, depth = 0; p && depth++ < 32; p = map.get(p)?.parentId || null)
      if (p === ancestor) return true
    return false
  }
  const termSet = [title, ...readFields(map.get(id)?.fields).aliases].filter(Boolean)
  const mentions =
    panel !== 'links'
      ? []
      : notes
          .filter((n) => n.id !== id)
          .flatMap((n) =>
            n.blocks.flatMap((b) => {
              const term = termSet.find((s) => b.text.includes(s))
              return term ? [{ n, b, term }] : []
            })
          )
  const types = {
    text: t('文本', 'Text'),
    date: t('日期', 'Date'),
    number: t('数字', 'Number'),
    select: t('单选', 'Select'),
    multi: t('多选', 'Multiple'),
    checkbox: t('复选框', 'Checkbox'),
    note: t('关联笔记', 'Note')
  }
  const assets = new Map<string, { size: number | null; notes: LibraryEntry[] }>()
  for (const note of notes)
    for (const asset of note.assets) {
      if (!assets.has(asset.name)) assets.set(asset.name, { size: asset.size, notes: [] })
      assets.get(asset.name)!.notes.push(note)
    }
  const more = <button onClick={() => setLimit(limit + 40)}>{t('显示更多', 'Show more')}</button>
  return (
    <div className="nw-list">
      {status && <small role="status">{status}</small>}
      {panel === 'fields' && !status && (
        <>
          {(['tags', 'aliases'] as const).map((k) => (
            <label key={k}>
              {k === 'tags' ? t('笔记标签', 'Note tags') : t('别名', 'Aliases')}
              <input
                defaultValue={fields[k].join(', ')}
                placeholder={t('用逗号分隔', 'Separate with commas')}
                onChange={(e) => update({ ...fields, [k]: list(e.target.value) })}
              />
            </label>
          ))}
          {fields.properties.map((p, i) => {
            const change = (value: string[]) =>
              update({ ...fields, properties: fields.properties.map((v, j) => (i === j ? { ...v, value } : v)) })
            return (
              <label key={i}>
                {p.name}
                {p.type === 'checkbox' ? (
                  <input
                    type="checkbox"
                    checked={p.value[0] === '1'}
                    onChange={(e) => change([e.target.checked ? '1' : '0'])}
                  />
                ) : p.type === 'note' || p.type === 'select' || p.type === 'multi' ? (
                  <select
                    multiple={p.type === 'multi'}
                    value={p.type === 'multi' ? p.value : p.value[0] || ''}
                    onChange={(e) => change(Array.from(e.target.selectedOptions, (o) => o.value))}
                  >
                    {p.type !== 'multi' && <option value="">—</option>}
                    {p.type === 'note'
                      ? notes
                          .filter((x) => x.id !== id)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.title}
                            </option>
                          ))
                      : p.options.map((o) => <option key={o}>{o}</option>)}
                  </select>
                ) : (
                  <input type={p.type} value={p.value[0] || ''} onChange={(e) => change([e.target.value])} />
                )}
                {p.type === 'note' && p.value[0] && (
                  <button onClick={() => open(p.value[0])}>{t('打开', 'Open')}</button>
                )}
                <button
                  onClick={() => update({ ...fields, properties: fields.properties.filter((x) => x !== p) })}
                >
                  {t('移除属性', 'Remove property')}
                </button>
              </label>
            )
          })}
          <form
            className="nw-list"
            onSubmit={(e) => {
              e.preventDefault()
              const form = new FormData(e.currentTarget),
                name = String(form.get('name')).trim(),
                options = list(String(form.get('options') || ''))
              if (
                !name ||
                fields.properties.some((p) => p.name === name) ||
                (['select', 'multi'].includes(type) && !options.length)
              )
                return
              update({ ...fields, properties: [...fields.properties, { name, type, value: [], options }] })
              e.currentTarget.reset()
            }}
          >
            <input name="name" required placeholder={t('属性名称', 'Property name')} />
            <select value={type} onChange={(e) => setType(e.target.value as Property['type'])}>
              {Object.entries(types).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {['select', 'multi'].includes(type) && (
              <input name="options" required placeholder={t('选项，用逗号分隔', 'Comma-separated options')} />
            )}
            <button>{t('添加属性', 'Add property')}</button>
          </form>
        </>
      )}
      {panel === 'links' && (
        <>
          <b>
            {t('反向链接', 'Backlinks')} · {links.length}
          </b>
          {links.map((x, i) => (
            <button
              key={i}
              className="nw-result"
              onClick={() => navigateToReference({ targetType: x.sourceType, targetId: x.sourceId })}
            >
              {localizeGeneratedName(x.sourceTitle, false)}
              <small>{localizeLocationPath(x.sourcePath || '')}</small>
              {x.sourcePreview}
            </button>
          ))}
          <b>
            {t('未链接提及', 'Unlinked mentions')} · {mentions.length}
          </b>
          {mentions.slice(0, limit).map(({ n, b, term }) => (
            <div key={b.id} className="nw-row">
              <button
                className="nw-result"
                onClick={() => {
                  requestBlockReveal(n.id, b.id)
                  open(n.id)
                }}
              >
                {n.title}
                <small>{b.text.slice(Math.max(0, b.text.indexOf(term) - 16)).slice(0, 100)}</small>
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await linkMention(n.id, b.id, term, id)
                    refreshNow((x) => x + 1)
                  })
                }
              >
                {t('链接', 'Link')}
              </button>
            </div>
          ))}
          {mentions.length > limit && more}
        </>
      )}
      {panel === 'files' && (
        <>
          <b>{t('导入 Markdown', 'Import Markdown')}</b>
          <small>
            {t(
              '保存到当前目录。请同时选中引用的本地图片，或选择整个文件夹。',
              'Import here. Include local images or select the whole folder.'
            )}
          </small>
          <div className="nw-pickers">
            {[false, true].map((dir) => (
              <label className="nw-picker" key={String(dir)}>
                {dir ? <FolderOutlined /> : <FileTextOutlined />}
                {dir ? t('选择文件夹', 'Choose folder') : t('选择文件', 'Choose files')}
                <input
                  type="file"
                  aria-label={dir ? t('选择文件夹', 'Choose folder') : t('选择文件', 'Choose files')}
                  accept={dir ? undefined : '.md,.markdown,image/png,image/jpeg,image/webp,image/gif,image/avif'}
                  multiple
                  disabled={busy}
                  {...(dir ? { webkitdirectory: '' } : {})}
                  onChange={(e) => {
                    const files = Array.from(e.target.files || [])
                    e.target.value = ''
                    if (files.length)
                      void run(async () => {
                        try {
                          const ids = await importMarkdown(files, id, boardId, parentId)
                          open(ids[0])
                        } catch {
                          setStatus(
                            t(
                              '导入未完成。请核对已创建的笔记、图片路径和文件编码。',
                              'Check imported notes, image paths and file encoding.'
                            )
                          )
                        }
                      })
                  }}
                />
              </label>
            ))}
          </div>
          <b>{t('导出并附带图片', 'Export with images')}</b>
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="one">{t('当前笔记', 'Current note')}</option>
            {parentId && <option value="folder">{t('当前目录及下级', 'Current folder tree')}</option>}
            <option value="board">{t('当前看板', 'Current kanban')}</option>
            <option value="project">{t('整个项目', 'Entire project')}</option>
          </select>
          <div className="nw-row nw-formats">
            {(['md', 'html', 'pdf'] as NoteExport['format'][]).map((format) => (
              <button
                key={format}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const ids =
                      scope === 'one'
                        ? [id]
                        : notes
                            .filter(
                              (x) =>
                                scope === 'project' ||
                                (scope === 'board' ? x.boardId === boardId : under(x, parentId!))
                            )
                            .map((x) => x.id)
                    await Promise.all(ids.map(flush))
                    const missing = await repo.exportNotes({ format, ids, projectId })
                    setStatus(missing ? t('缺失或损坏的图片', 'Missing or damaged images') + ' · ' + missing : '')
                  })
                }
              >
                {format === 'md' ? 'Markdown' : format.toUpperCase()}
              </button>
            ))}
          </div>
          <b>
            {t('项目图片', 'Project images')} · {assets.size}
          </b>
          {Array.from(assets)
            .slice(0, limit)
            .map(([name, a]) => (
              <div className="nw-row nw-asset" key={name}>
                {a.size !== null && <img loading="lazy" src={'yishankanban-attachment://image/' + name} />}
                <div>
                  <small>
                    {a.size === null ? t('图片缺失', 'Missing image') : Math.ceil(a.size / 1024) + ' KB'} ·{' '}
                    {a.notes.length} {t('篇引用', 'notes')}
                  </small>
                  {a.notes.map((x) => (
                    <button key={x.id} onClick={() => open(x.id)}>
                      {x.title}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          {assets.size > limit && more}
        </>
      )}
    </div>
  )
}
