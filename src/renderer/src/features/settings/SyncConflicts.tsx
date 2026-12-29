import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SyncConflictItem } from '../../../../shared/types'
import { localize, formatLocalized } from '../../contexts/LanguageContext'
import { captureWorkspaceGuard, workspaceRepository } from '../../platform/electronWorkspaceRepository'
import { syncService } from '../../platform/electronSyncService'

const changed = 'yishankanban:conflicts-changed'
type Choice = { item: SyncConflictItem; remote: boolean }

function conflictTitle(item: SyncConflictItem): string {
  if (item.entityType === 'app_state') return ({
    page_filter_settings: localize('页面与今天设置', 'Page and Today settings'),
    tag_preferences: localize('标签分类设置', 'Tag categories'),
    tag_view_settings: localize('标签视图', 'Tag views'),
    focus: localize('推进列表', 'Focus list'),
    focus_settings: localize('推进设置', 'Focus settings'),
    schedule_settings: localize('日程设置', 'Schedule settings'),
    project_privacy_access: localize('隐私空间', 'Private space'),
    inbox_settings: localize('收件箱设置', 'Inbox settings'),
    important_settings: localize('重要任务设置', 'Important task settings'),
    assignment_destinations: localize('分配目标', 'Assignment destinations'),
    note_task_destination: localize('笔记任务位置', 'Note task destination')
  } as Record<string, string>)[item.entityId] || localize('工作空间设置', 'Workspace settings')
  return item.entityTitle && item.entityTitle !== item.entityId ? item.entityTitle : localize('未命名', 'Untitled')
}

export function ConflictList({ syncConflicts, language }: { syncConflicts: SyncConflictItem[]; language?: string }) {
  const [choice, choose] = useState<Choice | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const resolve = async ({ item, remote }: Choice) => {
    const active = captureWorkspaceGuard()
    setBusy(true)
    setFailed(false)
    try {
      await workspaceRepository.flushPendingWrites()
      if (!active()) return
      const page = await workspaceRepository.loadSyncConflicts(100)
      if (!active()) return
      if (page.items.some(row => row.id === item.id && row.createdAt === item.createdAt
        && row.localPreview === item.localPreview && row.remotePreview === item.remotePreview)) {
        await workspaceRepository.resolveSyncConflict(item.id, remote ? 'use_remote' : 'keep_local')
        if (active()) void syncService.runNow().catch(() => undefined)
      }
      choose(null)
    } catch { setFailed(true) }
    finally {
      setBusy(false)
      if (active()) window.dispatchEvent(new Event(changed))
    }
  }
  return (
    <div className="sync-conflict-list">
      {syncConflicts.length === 0 && <div className="data-management-empty">{localize('暂无需要处理的冲突', 'No conflicts need attention')}</div>}
      {syncConflicts.map((conflict) => <div className="sync-conflict-row" key={conflict.id}>
        <div className="sync-conflict-main"><strong>{conflictTitle(conflict)}</strong>
          <span>{formatLocalized('{type} · 冲突字段：{fields}', '{type} · Conflicting fields: {fields}', {
            type: ({ project: localize('项目', 'Project'), board: localize('看板', 'Kanban'), card: localize('卡片', 'Card'), reminder_settings: localize('提醒设置', 'Reminder settings'), card_relation: localize('卡片关系', 'Card relation'), note_document: localize('笔记', 'Note'), note_block: localize('笔记块', 'Note block'), tag: 'Tag', app_state: localize('设置', 'Setting'), focus_record: localize('推进记录', 'Focus record') })[conflict.entityType],
            fields: [...new Set(conflict.conflictingFields.map((field) => ({
              executionMode: localize('看板执行顺序', 'Kanban execution mode'), childMode: localize('子任务执行顺序', 'Subtask execution mode'),
              noteId: localize('所属笔记', 'Note'), statusChangedAt: localize('状态变更时间', 'Status change time'),
              cardType: localize('卡片类型', 'Card type'), contentMode: localize('内容格式', 'Content format'),
              focusMinutes: localize('推进时长', 'Focus duration'), pomodoroCount: localize('番茄数', 'Pomodoros'),
              tagIds: localize('标签', 'Tags'), tagChanges: localize('标签', 'Tags'), createdAt: localize('创建时间', 'Creation time'),
              title: localize('标题', 'Title'), content: localize('正文', 'Content'), status: localize('状态', 'Status'),
              executionStatus: localize('执行状态', 'Execution status'), lifecycleStatus: localize('归档和删除状态', 'Lifecycle'),
              availableAt: localize('开始时间', 'Start time'), dueAt: localize('截止时间', 'Due time'),
              flagged: localize('重要标记', 'Important'), boardId: localize('所属看板', 'Kanban'),
              parentId: localize('上级位置', 'Parent'), projectId: localize('所属项目', 'Project'),
              nowTodayDate: localize('今天日期', 'Today date'), nowTodayCardIds: localize('今天任务', 'Today tasks'),
              nowPrimaryCardId: localize('首要任务', 'Primary task'), nowPrimaryExpiresAt: localize('首要任务有效期', 'Primary task expiration'),
              nowSkippedUntil: localize('跳过安排', 'Skipped tasks'),
              __delete__: localize('删除', 'Deletion'), block: localize('内容', 'Content'),
              parentBlockId: localize('层级位置', 'Parent'), sort: localize('排列顺序', 'Order'),
              blockType: localize('块类型', 'Block type'), deletedAt: localize('删除状态', 'Deletion state')
            } as Record<string, string>)[field.replace(/^(patch|value)\./, '').split('.')[0]] || localize('其他属性', 'Other properties')))].join('、') || localize('未知', 'Unknown')
          })}</span>
          {(conflict.entityType === 'note_block' || conflict.entityType === 'reminder_settings') && <div className="sync-conflict-previews">
            <div><b>{localize('本机内容', 'This device')}</b><p>{conflict.localPreview || localize('内容为空或不可用', 'Empty or unavailable')}</p></div>
            <div><b>{localize('云端内容', 'Cloud version')}</b><p>{conflict.remotePreview || localize('内容为空或不可用', 'Empty or unavailable')}</p></div>
          </div>}
        </div>
        <time>{new Date(conflict.createdAt).toLocaleString(language === 'en' ? 'en-US' : 'zh-CN')}</time>
        <div className="sync-conflict-actions">
          {choice?.item.id === conflict.id ? <>
            <span>{choice.remote
              ? localize('确认使用远端版本？本机冲突字段将被覆盖，无法撤销。', 'Use the remote version? This overwrites local conflicting fields and cannot be undone.')
              : localize('确认保留本机版本并同步到其他设备？', 'Keep this version and sync it to your other devices?')}</span>
            <button disabled={busy} onClick={() => choose(null)}>{localize('取消', 'Cancel')}</button>
            <button disabled={busy} onClick={() => void resolve(choice)}>{choice.remote ? localize('确认使用远端', 'Confirm remote') : localize('确认保留本机', 'Confirm local')}</button>
          </> : <>
            <button disabled={busy} onClick={() => choose({ item: conflict, remote: false })}>{localize('保留本机', 'Keep local')}</button>
            <button disabled={busy} onClick={() => choose({ item: conflict, remote: true })}>{localize('使用远端', 'Use remote')}</button>
          </>}
        </div>
      </div>)}
      {failed && <p role="alert">{localize('未能处理冲突，请检查未保存的修改后重试。', 'Check unsaved edits and try resolving the conflict again.')}</p>}
    </div>
  )
}

// Only opaque conflict IDs are kept locally. A lock change, reload or workspace
// switch must not turn an already deferred conflict into a new notification.
const deferredKey = 'sync.deferredConflictIds'
function deferredIds(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(deferredKey) || '[]')
    return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [])
  } catch { return new Set() }
}

export function SyncConflictDialog({ locked }: { locked: boolean }) {
  const [items, setItems] = useState<SyncConflictItem[]>([])
  const [visible, setVisible] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    setVisible(false)
    setItems([])
    const deferred = deferredIds()
    let seen = new Set<string>()
    let request = 0
    const refresh = async () => {
      if (locked) return
      const current = ++request
      const active = captureWorkspaceGuard()
      try {
        const page = await workspaceRepository.loadSyncConflicts(100)
        if (request !== current || !active()) return
        if (page.items.some(item => !seen.has(item.id) && !deferred.has(item.id))) setVisible(true)
        if (!page.items.length) setVisible(false)
        seen = new Set(page.items.map(item => item.id))
        setItems(page.items)
      } catch (error) { console.error('Could not refresh sync conflicts', error) }
    }
    const reset = () => { seen.clear(); setItems([]); setVisible(false); void refresh() }
    const unsubscribe = syncService.onState(state => {
      if (state === 'success' || state === 'failed') window.dispatchEvent(new Event(changed))
    })
    window.addEventListener(changed, refresh)
    window.addEventListener('yishankanban:workspace-switched', reset)
    reset()
    return () => {
      request++
      unsubscribe()
      window.removeEventListener(changed, refresh)
      window.removeEventListener('yishankanban:workspace-switched', reset)
    }
  }, [locked])
  useEffect(() => {
    if (!locked && visible && items.length && !dialog.current?.open) dialog.current?.showModal()
  }, [visible, locked, items])
  if (locked || !visible || !items.length) return null
  const defer = () => {
    const ids = deferredIds()
    for (const item of items) ids.add(item.id)
    try { localStorage.setItem(deferredKey, JSON.stringify([...ids].slice(-2000))) } catch { /* Session-only */ }
    setVisible(false)
  }
  return createPortal(<dialog ref={dialog} className="sync-review" aria-labelledby="sync-review-title" onCancel={defer}>
    <header className="sync-conflict-actions">
      <strong id="sync-review-title">{localize('同步冲突', 'Sync conflicts')}</strong>
      <button onClick={defer}>{localize('稍后处理', 'Review later')}</button>
    </header>
    <ConflictList syncConflicts={items} language={localize('zh', 'en')} />
  </dialog>, document.body)
}
