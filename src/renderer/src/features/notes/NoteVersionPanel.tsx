import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { NoteVersion } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'
import { workspaceRepository } from '../../platform/electronWorkspaceRepository'

const NoteVersionPreview = lazy(() => import('./NoteVersionPreview'))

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

export function NoteVersionPanel({ noteId, onClose, onRestored }: {
  noteId: string
  onClose: () => void
  onRestored: (markdown: string) => void
}): React.JSX.Element {
  const [versions, setVersions] = useState<NoteVersion[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      const page = await workspaceRepository.loadNoteVersions(noteId, null, 100)
      setVersions(page.items)
      setSelectedId((current) => current && page.items.some((item) => item.id === current) ? current : page.items[0]?.id || null)
      setError(null)
    } catch (reason) {
      console.error('Failed to load note versions', reason)
      const message = reason instanceof Error ? reason.message : String(reason || '')
      setError(/No handler registered|is not a function|loadNoteVersions/i.test(message)
        ? localize('版本功能已更新，请完全退出并重新打开 YishanKanban 后再试', 'Version history was updated. Quit and reopen YishanKanban, then try again.')
        : localize('无法读取版本历史，请重试', 'Could not load version history. Try again.'))
    }
  }, [noteId])
  useEffect(() => { void load() }, [load])
  const selected = versions.find((item) => item.id === selectedId) || null
  const create = async (): Promise<void> => {
    setBusy(true)
    try { await workspaceRepository.flushPendingWrites(); await workspaceRepository.createNoteVersion(noteId, name); setName(''); await load() } catch (reason) { console.error('Failed to save note version', reason); setError(versionFailureMessage(reason, 'save')) }
    finally { setBusy(false) }
  }
  const restore = async (): Promise<void> => {
    if (!selected || !window.confirm(localize('恢复后，当前内容会先保存为保护版本。继续吗？', 'Your current content will be saved as a protection version first. Continue?'))) return
    setBusy(true)
    try {
      await workspaceRepository.flushPendingWrites()
      const restored = await workspaceRepository.restoreNoteVersion(noteId, selected.id)
      onRestored(restored.markdownProjection)
      onClose()
    } catch (reason) { console.error('Failed to restore note version', reason); setError(versionFailureMessage(reason, 'restore')); setBusy(false) }
  }
  return createPortal(<div className="note-version-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose()
  }}><section className="note-version-panel" role="dialog" aria-modal="true" aria-label={localize('版本历史', 'Version history')}>
    <header><strong>{localize('版本历史', 'Version history')}</strong><button type="button" onClick={onClose}>×</button></header>
    <div className="note-version-create"><input value={name} maxLength={120} onChange={(event) => setName(event.target.value)}
      placeholder={localize('版本名称（可选）', 'Version name (optional)')} />
      <button type="button" className="primary" disabled={busy} onClick={() => void create()}>{localize('保存版本', 'Save version')}</button></div>
    {error && <p className="note-version-error">{error}</p>}
    <div className="note-version-body"><ol className="note-version-list">
      {versions.map((version) => <li key={version.id}><button type="button" className={version.id === selectedId ? 'selected' : ''} onClick={() => setSelectedId(version.id)}>
        <span>{version.name || (version.kind === 'automatic' ? localize('自动版本', 'Automatic') : version.kind === 'protection' ? localize('恢复前保护', 'Before restore') : localize('手动版本', 'Manual'))}</span>
        <time>{new Date(version.createdAt).toLocaleString()}</time>
      </button></li>)}
      {!versions.length && <li className="empty">{localize('还没有历史版本', 'No versions yet')}</li>}
    </ol><div className="note-version-preview">
      {selected ? <>{selected.missingAssetNames.length > 0 && <div className="note-version-resource-warning" role="status">
        {localize(`此版本缺少 ${selected.missingAssetNames.length} 个图片资源；仍可恢复文字与现有资源。`,
          `This version is missing ${selected.missingAssetNames.length} image resources. Text and available resources can still be restored.`)}
      </div>}<div className="note-version-preview-actions"><button type="button" disabled={busy} onClick={() => void workspaceRepository.setNoteVersionPinned(noteId, selected.id, !selected.pinned).then(load)}>
        {selected.pinned ? localize('取消保留', 'Unpin') : localize('永久保留', 'Keep')}</button><button type="button" className="primary" disabled={busy} onClick={() => void restore()}>{localize('恢复此版本', 'Restore')}</button></div>
        <Suspense fallback={<span>{localize('正在加载预览…', 'Loading preview…')}</span>}>
          <NoteVersionPreview key={selected.id} version={selected} />
        </Suspense></> : <span>{localize('选择一个版本进行预览', 'Select a version to preview')}</span>}
    </div></div>
  </section></div>, document.body)
}
