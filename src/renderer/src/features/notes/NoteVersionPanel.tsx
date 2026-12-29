import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { NoteVersion } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { VersionHistoryIcon } from '../../components/icons/AppIcons'
import { PushpinFilled, PushpinOutlined } from '../../components/icons/Glyph'
import { flushNoteDraft, workspaceRepository } from '../../platform/electronWorkspaceRepository'

import { NoteVersionDiff } from './NoteVersionDiff'

const NoteVersionPreview = lazy(() => import('./NoteVersionPreview'))

function versionTitle(version: NoteVersion): string {
  if (version.kind === 'protection' && version.name === 'Before sync') return localize('同步前保护', 'Before sync')
  if (version.kind === 'protection') return localize('恢复前保护', 'Before restore')
  return version.name || (version.kind === 'automatic' ? localize('自动版本', 'Automatic')
    : localize('手动版本', 'Manual'))
}

function versionFailureMessage(reason: unknown, operation: 'save' | 'restore'): string {
  const message = reason instanceof Error ? reason.message : String(reason || '')
  if (/No handler registered|is not a function|createNoteVersion|restoreNoteVersion/i.test(message)) {
    return localize('版本功能已更新，请完全退出并重新打开 YishanKanban 后再试', 'Version history was updated. Quit and reopen YishanKanban, then try again.')
  }
  if (/SQLITE_BUSY|database is locked|database is busy/i.test(message)) {
    return localize('笔记正在保存，请稍等片刻后重试', 'The note is still being saved. Wait a moment and try again.')
  }
  return operation === 'save'
    ? localize('版本保存失败，请重试', 'Could not save the version. Try again.')
    : localize('版本恢复失败，请重试', 'Could not restore the version. Try again.')
}

export function NoteVersionPanel({ noteId, onClose, onRestored, previewSlot }: {
  previewSlot?: HTMLDivElement
  noteId: string
  onClose: () => void
  onRestored: (markdown: string) => void
}): React.JSX.Element {
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [versions, setVersions] = useState<NoteVersion[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [comparison, setComparison] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      const page = await workspaceRepository.loadNoteVersions(noteId, null, 100)
      setVersions(page.items)
      setSelectedId((current) => current && page.items.some((item) => item.id === current) ? current : previewSlot ? null : page.items[0]?.id || null)
      setError(null)
    } catch (reason) {
      console.error('Failed to load note versions', reason)
      const message = reason instanceof Error ? reason.message : String(reason || '')
      setError(/No handler registered|is not a function|loadNoteVersions/i.test(message)
        ? localize('版本功能已更新，请完全退出并重新打开 YishanKanban 后再试', 'Version history was updated. Quit and reopen YishanKanban, then try again.')
        : localize('无法读取版本历史，请重试', 'Could not load version history. Try again.'))
    }
  }, [noteId, previewSlot])
  useEffect(() => { void load() }, [load])
  const locale = localize('zh-CN', 'en-US')
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: 'short', hourCycle: 'h23' })
  const selected = versions.find((item) => item.id === selectedId) || null
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const group = (date: Date) => {
    if (!previewSlot) return day.format(date)
    if (date.toDateString() === today.toDateString()) return localize('今天', 'Today')
    if (date.toDateString() === yesterday.toDateString()) return localize('昨天', 'Yesterday')
    return localize('更早', 'Earlier')
  }
  const compare = async () => {
    if (busy) return
    if (comparison !== null) {
      setComparison(null)
      return
    }
    setBusy(true)
    try {
      await flushNoteDraft(noteId)
      if (!mounted.current) return
      const current = await workspaceRepository.loadNoteDocument(noteId)
      setComparison(current.markdownProjection)
      setError(null)
    } catch {
      setError(localize('无法读取当前版本，请确认笔记已保存后重试', 'Save your note and try comparing again.'))
    } finally { setBusy(false) }
  }
  const selectVersion = async (id: string) => {
    if (busy) return
    setBusy(true)
    try {
      await flushNoteDraft(noteId)
      setComparison(null)
      setSelectedId(id)
      setError(null)
    } catch {
      setError(localize('当前笔记尚未保存，请先保存再预览', 'Save the current note before previewing.'))
    } finally { setBusy(false) }
  }
  const create = async (): Promise<void> => {
    setBusy(true)
    try {
      await flushNoteDraft(noteId)
      await workspaceRepository.flushPendingWrites()
      if (!mounted.current) return
      const created = await workspaceRepository.createNoteVersion(noteId, name)
      setName('')
      await load()
      setComparison(null)
      if (!previewSlot) setSelectedId(created.id)
    } catch (reason) { console.error('Failed to save note version', reason); setError(versionFailureMessage(reason, 'save')) }
    finally { setBusy(false) }
  }
  const togglePin = async (): Promise<void> => {
    if (!selected || busy) return
    setBusy(true)
    try {
      const updated = await workspaceRepository.setNoteVersionPinned(noteId, selected.id, !selected.pinned)
      if (!updated) throw new Error('Version unavailable')
      await load()
    } catch {
      setError(localize('保留设置未保存，请重试', 'Could not update retention. Try again.'))
    } finally { setBusy(false) }
  }
  const restore = async (): Promise<void> => {
    if (!selected || !window.confirm(localize('恢复后，当前内容会先保存为保护版本。继续吗？', 'Your current content will be saved as a protection version first. Continue?'))) return
    setBusy(true)
    try {
      await flushNoteDraft(noteId)
      await workspaceRepository.flushPendingWrites()
      if (!mounted.current) return
      const restored = await workspaceRepository.restoreNoteVersion(noteId, selected.id)
      onRestored(restored.markdownProjection)
      if (mounted.current) onClose()
    } catch (reason) { console.error('Failed to restore note version', reason); setError(versionFailureMessage(reason, 'restore')); setBusy(false) }
  }
  const form = <form className="note-version-create" onSubmit={event => { event.preventDefault(); if (!busy) void create() }}>
        <input aria-label={localize('版本名称', 'Version name')} value={name} maxLength={120} onChange={(event) => setName(event.target.value)}
      placeholder={localize('版本名称（可选）', 'Version name (optional)')} />
        <button type="submit" className="primary" disabled={busy}>{localize('保存版本', 'Save version')}</button>
      </form>
  const list = <ol className="note-version-list">
      {versions.map((version, index) => {
        const date = new Date(version.createdAt)
        const dayLabel = group(date)
        const newDay = index === 0 || dayLabel !== group(new Date(versions[index - 1].createdAt))
        return <li key={version.id}>
          {newDay && <div className="note-version-day">{dayLabel}</div>}
          <button type="button" aria-current={version.id === selectedId} className={version.id === selectedId ? 'selected' : ''}
            title={versionTitle(version)} disabled={busy} onClick={() => void selectVersion(version.id)}>
            <time dateTime={version.createdAt}>{previewSlot && dayLabel === localize('更早', 'Earlier') ? day.format(date) : clock.format(date)}</time>
            <span>{versionTitle(version)}</span>
            {version.pinned && <i aria-label={localize('永久保留', 'Kept')}><PushpinFilled /></i>}
          </button>
        </li>
      })}
      {!versions.length && <li className="empty">{localize('还没有历史版本', 'No versions yet')}</li>}
    </ol>
  const preview = <div className="note-version-preview">
      {previewSlot && error && <p role="alert" className="note-version-error">{error}</p>}
      {selected ? <>{selected.missingAssetNames.length > 0 && <div className="note-version-resource-warning" role="status">
        {localize(`此版本缺少 ${selected.missingAssetNames.length} 个图片资源；仍可恢复文字与现有资源。`,
          `This version is missing ${selected.missingAssetNames.length} image resources. Text and available resources can still be restored.`)}
      </div>}<div className="note-version-preview-actions">
        <div className="note-version-summary">
          <strong title={versionTitle(selected)}>{versionTitle(selected)}</strong>
          <time dateTime={selected.createdAt}>{day.format(new Date(selected.createdAt))} · {clock.format(new Date(selected.createdAt))}</time>
        </div>
        {previewSlot && <button type="button" disabled={busy} onClick={() => { setComparison(null); setSelectedId(null) }}>
          {localize('返回当前版本', 'Back to current')}</button>}
        <button type="button" disabled={busy} aria-pressed={comparison !== null} onClick={() => void compare()}>
          {comparison === null ? localize('与当前版本对比', 'Compare with current') : localize('返回历史预览', 'Back to preview')}
        </button>
        <button type="button" disabled={busy} aria-pressed={selected.pinned} onClick={() => void togglePin()}>
          {selected.pinned ? <PushpinFilled /> : <PushpinOutlined />}
          {selected.pinned ? localize('取消保留', 'Unpin') : localize('永久保留', 'Keep')}</button><button type="button" className="primary" disabled={busy} onClick={() => void restore()}>{localize('恢复此版本', 'Restore')}</button></div>
        {comparison !== null ? <NoteVersionDiff before={selected.markdown} after={comparison} /> :
        <Suspense fallback={<span>{localize('正在加载预览…', 'Loading preview…')}</span>}>
          <NoteVersionPreview key={selected.id} version={selected} />
        </Suspense>}</> : <div className="note-version-empty"><VersionHistoryIcon />
          <strong>{localize('保存当前笔记的版本', 'Save a version of this note')}</strong>
          <span>{localize('保存后可在这里预览和恢复。', 'Preview and restore saved versions here.')}</span>
        </div>}
    </div>
  if (previewSlot) return <>
    {form}
    {!selected && error && <p role="alert" className="note-version-error">{error}</p>}
    {list}
    {selected && createPortal(<div className="nw-history-preview" aria-label={localize('历史版本预览', 'Version preview')}>
      {preview}
    </div>, previewSlot)}
  </>
  return createPortal(<div className="note-version-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose()
  }}><section className="note-version-panel" role="dialog" aria-modal="true" aria-label={localize('版本历史', 'Version history')}>
    <header>
      <strong><VersionHistoryIcon />{localize('版本历史', 'Version history')}</strong>
      {form}
      <button aria-label={localize('关闭', 'Close')} type="button" onClick={onClose}>×</button>
    </header>
    {error && <p className="note-version-error">{error}</p>}
    <div className="note-version-body">{list}{preview}</div>
  </section></div>, document.body)
}
