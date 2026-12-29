import type { NoteMetadataCommand } from '../../../shared/types'
import { uid } from '../../../shared/utils/uid'
import type { Note, NoteEntry, NoteStatus } from '../../../shared/types/note'
import { showAppChoice } from '../components/feedback/AppDialogPopover'
import { localize } from '../contexts/LanguageContext'
import { captureWorkspaceGuard, prepareNoteDeletion } from '../platform/electronWorkspaceRepository'
import type { NoteWorkspace } from './noteWorkspace'

type Seed = { title: string; content: string }

export function createNoteOperations(workspace: NoteWorkspace) {
  function submit(boardId: string, parentId: string | null, seeds: Seed[], before?: string | null, edit = false) {
    if (!seeds.length || !workspace.canCreate(boardId)) return null
    const seen = new Set<string>()
    for (let id = parentId; id;) {
      const item = workspace.entry(id)
      if (!item || item.boardId !== boardId || item.status === 'done' || seen.has(id)
        || item.lifecycle !== 'normal' || seen.size + 1 >= workspace.maxDepth) {
        workspace.notice(localize('无法在此层级创建笔记，请选择其他目录。', 'Choose a different folder for this note.'))
        return null
      }
      seen.add(id)
      id = item.parentId
    }
    const entries = seeds.map(seed => ({ id: uid(), title: seed.title, text: seed.content }))
    const active = captureWorkspaceGuard()
    const saved = workspace.create({ boardId, parentId, beforeId: before ?? null, entries }, edit).catch(() => {
      if (active()) workspace.notice(localize('创建笔记失败，请重试。', 'Could not create notes. Please try again.'))
      return false
    })
    return { id: entries[0].id, saved }
  }

  function create(board: string, parent: string | null = null, before?: string | null) {
    return submit(board, parent, [{ title: '', content: '' }], before, true)?.id ?? ''
  }

  async function createReferenced(board: string, title: string) {
    const pending = submit(board, null, [{ title, content: '' }])
    return pending && await pending.saved ? pending.id : null
  }

  async function batch(board: string, parent: string | null, items: Seed[]) {
    const seeds = items.map(item => ({ title: item.title.trim(), content: item.content.trim() })).filter(item => item.title)
    return submit(board, parent, seeds)?.saved ?? false
  }

  async function commit(note: Note, command: NoteMetadataCommand): Promise<boolean> {
    const active = captureWorkspaceGuard()
    if (!note.metadataVersion) {
      await workspace.reload(note.id)
      if (active()) workspace.notice(localize('请核对最新笔记后重试。', 'Review the latest note and try again.'))
      return false
    }
    try {
      const result = await workspace.commit(note.id, command, note.metadataVersion)
      if (!active()) return false
      if (result === 'conflict') {
        workspace.notice(localize('笔记版本冲突，已加载最新内容，请核对后重试。', 'Note version conflict. Review the latest content and retry.'))
        return false
      }
      return true
    } catch {
      if (!active()) return false
      await workspace.reload(note.id)
      if (active()) workspace.notice(localize('笔记信息未保存，请重试。', 'Could not save note details. Please try again.'))
      return false
    }
  }

  async function rename(id: string, title: string, source?: NoteEntry) {
    const item = source ?? workspace.entry(id)
    if (!item) return false
    if (item.id !== id) return false
    if (item.kind === 'directory') return workspace.renameDirectory(item.id, title)
    return commit(item, { action: 'rename', title })
  }

  async function setStatus(note: Note, status: NoteStatus) {
    if (note.lifecycle === 'deleted') return false
    if (status === note.status) return true
    const active = captureWorkspaceGuard()
    if (status === 'done') {
      try {
        const remaining = await workspace.unfinishedChildren(note.id)
        if (!active()) return false
        if (remaining > 0) {
          const choice = await showAppChoice({
            title: localize('仍有未完成的子笔记', 'Some nested notes are unfinished'),
            choices: [
              { label: localize('取消', 'Cancel'), value: 'cancel' },
              { label: localize('仍然完成', 'Complete anyway'), value: 'complete', primary: true }
            ]
          })
          if (choice !== 'complete' || !active()) return false
        }
      } catch {
        if (active()) workspace.notice(localize('无法检查子笔记状态，请重试。', 'Could not check nested notes. Try again.'))
        return false
      }
    }
    const saved = await commit(note, { action: 'setStatus', status })
    if (saved && active()) workspace.hierarchyChanged([note.parentId, note.id])
    return saved
  }

  async function remove(note: Note) {
    if (note.lifecycle === 'deleted') return false
    const active = captureWorkspaceGuard()
    try {
      await prepareNoteDeletion(note.id)
    } catch {
      if (active()) workspace.notice(localize('笔记还有未保存的修改，已取消删除。请检查保存状态后重试。', 'Save pending note changes before deleting.'))
      return false
    }
    if (!active()) return false
    const saved = await commit(note, { action: 'delete' })
    if (saved && active()) workspace.hierarchyChanged([note.parentId, note.id])
    return saved
  }

  async function move(id: string, board: string, before?: string | null, parent?: string | null, source?: NoteEntry) {
    const item = workspace.entry(id) ?? (source?.id === id ? source : undefined)
    if (!item) return false
    if (item.kind === 'directory') return workspace.moveDirectory(id, board, before, parent)
    if (before === id || parent === id) return false
    const active = captureWorkspaceGuard()
    try {
      const result = await workspace.move(item, board, before, parent)
      if (!active()) return false
      if (result !== 'applied') {
        if (result === 'conflict') {
          await workspace.reload(id)
          if (active()) workspace.notice(localize('笔记位置已变化，请核对后重试。', 'The note moved. Review its location and try again.'))
        } else workspace.notice(localize('无法移到此处，请选择其他目录。', 'Choose another destination for this note.'))
        return false
      }
      workspace.hierarchyChanged([item.parentId, parent])
      return true
    } catch {
      if (active()) workspace.notice(localize('笔记移动失败，请重试。', 'Could not move the note. Please try again.'))
      return false
    }
  }

  return { create, createReferenced, batch, rename, setStatus, remove, move }
}
