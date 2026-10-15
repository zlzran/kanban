import type { BoardParentDisplay, PageFilterSettings } from '../../../shared/types'
import { formatLocalized, localize, localizeGeneratedName } from '../contexts/LanguageContext'

export type UndoableState = Omit<Pick<BoardState,
  'projects' | 'tags' | 'boards' | 'boardDisplaySettings' | 'tagViewSettings'
  | 'themeSettings' | 'displaySettings' | 'inboxSettings' | 'importantSettings' | 'focusSettings'
  | 'scheduleSettings' | 'shortcuts' | 'pageFilterSettings'>, 'pageFilterSettings'> & {
    pageFilterSettings: Omit<PageFilterSettings, 'pageFocusTargets'>
  }

export interface ReversibleOperation {
  id: string
  description: string
  mergeKey: string
  forward: UndoableState
  inverse: UndoableState
  createdAt: number
}

export function takeUndoSnapshot(state: BoardState): UndoableState {
  const { pageFocusTargets: _pageFocusTargets, ...pageFilterSettings } = state.pageFilterSettings
  // BoardState updates are immutable, so retaining slice references is enough
  // for a stable undo snapshot. Deep-cloning the entire workspace here made
  // every basic card action proportional to the total database size.
  return {
    projects: state.projects, tags: state.tags, boards: state.boards,
    boardDisplaySettings: state.boardDisplaySettings, tagViewSettings: state.tagViewSettings,
    themeSettings: state.themeSettings, displaySettings: state.displaySettings,
    inboxSettings: state.inboxSettings, importantSettings: state.importantSettings, focusSettings: state.focusSettings,
    scheduleSettings: state.scheduleSettings, shortcuts: state.shortcuts, pageFilterSettings
  }
}

export function applyUndoSnapshot(current: BoardState, snapshot: UndoableState): BoardState {
  const currentCards = new Map(current.boards.flatMap((board) => board.cards.map((card) => [card.id, card] as const)))
  const currentBoards = new Map(current.boards.map((board) => [board.id, board] as const))
  const currentProjects = new Map(current.projects.map((project) => [project.id, project] as const))
  const cloned = structuredClone(snapshot)
  return { ...current, ...cloned,
    boardDisplaySettings: current.boardDisplaySettings,
    inboxSettings: current.inboxSettings,
    importantSettings: current.importantSettings,
    scheduleSettings: current.scheduleSettings,
    tagViewSettings: Object.fromEntries(Object.entries(cloned.tagViewSettings).map(([projectId, settings]) => [projectId, {
      ...settings,
      activeViewId: current.tagViewSettings[projectId]?.activeViewId ?? settings.activeViewId
    }])),
    projects: cloned.projects.map((project) => {
    const currentProject = currentProjects.get(project.id)
    return currentProject ? { ...project, focusMinutes: currentProject.focusMinutes, pomodoroCount: currentProject.pomodoroCount } : project
  }), pageFilterSettings: current.pageFilterSettings, boards: cloned.boards.map((board) => ({
    ...board,
    filter: currentBoards.get(board.id)?.filter ?? board.filter,
    ...(currentBoards.has(board.id) ? {
      focusMinutes: currentBoards.get(board.id)!.focusMinutes,
      pomodoroCount: currentBoards.get(board.id)!.pomodoroCount
    } : {}),
    cards: board.cards.map((card) => {
      const currentCard = currentCards.get(card.id)
      return currentCard ? { ...card, focusMinutes: currentCard.focusMinutes, pomodoroCount: currentCard.pomodoroCount } : card
    })
  })) }
}

function sameTagViewData(left: UndoableState['tagViewSettings'], right: UndoableState['tagViewSettings']): boolean {
  if (left === right) return true
  const ids = [...new Set([...Object.keys(left), ...Object.keys(right)])]
  return ids.every((id) => {
    const a = left[id]
    const b = right[id]
    return Boolean(a && b && a.views === b.views && a.statusViewBoardOrder === b.statusViewBoardOrder
      && a.statusViewBoardHeights === b.statusViewBoardHeights
      && a.projectInboxVisible === b.projectInboxVisible
      && a.taskViewPinned === b.taskViewPinned
      && a.statusViewPinned === b.statusViewPinned
      && a.notesViewPinned === b.notesViewPinned
      && a.notesShowArchived === b.notesShowArchived
      && a.notesHideEmptyContainers === b.notesHideEmptyContainers
      && a.statusViewWaitingMergeRepeats === b.statusViewWaitingMergeRepeats)
  })
}

function sameBoardData(left: UndoableState['boards'], right: UndoableState['boards']): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  return left.every((board, index) => {
    const other = right[index]
    if (board === other) return true
    if (!other || board.id !== other.id || board.cards !== other.cards) return false
    const { filter: _leftFilter, ...leftData } = board
    const { filter: _rightFilter, ...rightData } = other
    return Object.keys(leftData).every((key) => leftData[key as keyof typeof leftData] === rightData[key as keyof typeof rightData])
  })
}

export function sameUndoSnapshot(left: UndoableState, right: UndoableState): boolean {
  if (left.projects !== right.projects || left.tags !== right.tags || !sameBoardData(left.boards, right.boards)
    || !sameTagViewData(left.tagViewSettings, right.tagViewSettings)
    || left.themeSettings !== right.themeSettings || left.displaySettings !== right.displaySettings
    || left.focusSettings !== right.focusSettings
    || left.shortcuts !== right.shortcuts) return false
  return true
}

/**
 * Pure navigation and display choices stay undoable, but should not produce an
 * "operation completed" banner. Keep this normalization in one place so every
 * page, view, board filter, and card-display switch follows the same rule.
 */
export function shouldShowOperationNotice(before: UndoableState, after: UndoableState): boolean {
  const noticeRelevantSnapshot = (value: UndoableState): unknown => ({
    ...value,
    boardDisplaySettings: {},
    tagViewSettings: {},
    pageFilterSettings: {},
    boards: value.boards.map(({ filter: _filter, ...board }) => board)
  })
  return JSON.stringify(noticeRelevantSnapshot(before)) !== JSON.stringify(noticeRelevantSnapshot(after))
}

const titleOf = (title: string | undefined, fallbackZh: string, fallbackEn = fallbackZh, autoGenerated = false): string =>
  `“${title?.trim() ? localizeGeneratedName(title, autoGenerated) : localize(fallbackZh, fallbackEn)}”`
const arrow = (before: string, after: string): string => formatLocalized('已经从{before}改成了{after}', 'changed from {before} to {after}', { before, after })
const enabledLabel = (value: boolean): string => value ? localize('开启', 'On') : localize('关闭', 'Off')
const projectStatusLabel = (project: Project): string => project.deletedAt ? localize('已取消', 'Canceled') : project.archivedAt ? localize('已归档', 'Archived') : localize('正常', 'Active')
const boardStatusLabel = (board: Board): string => board.status === 'deleted' ? localize('已取消', 'Canceled') : board.status === 'archived' ? localize('已归档', 'Archived') : localize('正常', 'Active')
const cardStatusLabels: Record<BoardCard['status'], () => string> = {
  staged: () => localize('将来某时', 'Someday'), in_progress: () => localize('进行中', 'In progress'),
  done: () => localize('已完成', 'Completed'), abandoned: () => localize('已暂停', 'Paused'), deleted: () => localize('已取消', 'Canceled')
}
const filterStatusLabel = (value: keyof BoardFilter): string => value === 'waiting' ? localize('等待中', 'Waiting') : cardStatusLabels[value]()
const valuePreview = (value: string, empty = localize('无', 'None')): string => {
  const normalized = value.trim().replace(/\s+/g, ' ')
  if (!normalized) return empty
  return `“${normalized.length > 28 ? `${normalized.slice(0, 28)}…` : normalized}”`
}
const dateTimeLabel = (value: string | null): string => {
  if (!value) return localize('未设置', 'Not set')
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return value
  const two = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}
const filterLabel = (filter: BoardFilter): string => {
  const keys: Array<keyof BoardFilter> = ['waiting', 'staged', 'in_progress', 'done', 'abandoned', 'deleted']
  const selected = keys.filter((key) => filter[key]).map(filterStatusLabel)
  return selected.length ? selected.join(localize('、', ', ')) : localize('无', 'None')
}
const repeatLabel = (card: BoardCard): string => card.repeatEnabled
  ? formatLocalized('每 {count} {unit}', 'Every {count} {unit}', { count: card.repeatInterval, unit: ({ minute: localize('分钟', 'minute(s)'), hour: localize('小时', 'hour(s)'), day: localize('天', 'day(s)'), week: localize('周', 'week(s)'), month: localize('月', 'month(s)') } as const)[card.repeatUnit] })
  : localize('关闭', 'Off')
const projectTitleById = (state: UndoableState, id: string | null): string => {
  const project = state.projects.find((item) => item.id === id)
  return titleOf(project?.title, id ? '未知项目' : '全部项目', id ? 'Unknown project' : 'All projects', project?.titleAutoGenerated)
}
const boardTitleById = (state: UndoableState, id: string): string => {
  const board = state.boards.find((item) => item.id === id)
  return titleOf(board?.title, '未知看板', 'Unknown board', board?.titleAutoGenerated)
}
const tagListLabel = (state: UndoableState, ids: string[]): string => ids.length
  ? ids.map((id) => { const tag = state.tags.find((item) => item.id === id); return titleOf(tag?.title, '未知标签', 'Unknown tag', tag?.titleAutoGenerated) }).join(localize('、', ', '))
  : localize('无 Tag', 'No tags')
const parentDisplayLabel = (value: BoardParentDisplay | undefined): string => ({
  all: localize('全部', 'All'), waiting: localize('等待中', 'Waiting'), staged: localize('将来某时', 'Someday'),
  in_progress: localize('进行中', 'In progress'), done: localize('已完成', 'Completed'), abandoned: localize('已暂停', 'Paused')
}[value || 'all'])
const projectListLabel = (state: UndoableState, ids: string[]): string => ids.length
  ? ids.map((id) => { const project = state.projects.find((item) => item.id === id); return project ? localizeGeneratedName(project.title, project.titleAutoGenerated) : localize('未知项目', 'Unknown project') }).join(localize('、', ', '))
  : localize('全部项目', 'All projects')
const simpleValueLabel = (value: unknown): string => {
  if (typeof value === 'boolean') return enabledLabel(value)
  if (value === null || value === undefined || value === '') return localize('未设置', 'Not set')
  const labels: Record<string, string> = {
    'zh-CN': localize('简体中文', 'Simplified Chinese'), en: localize('English', 'English'), auto: localize('自适应', 'Auto'),
    narrow: localize('窄', 'Narrow'), medium: localize('中', 'Medium'), wide: localize('宽', 'Wide'), 'extra-wide': localize('超宽', 'Extra wide'),
    small: localize('小', 'Small'), large: localize('大', 'Large'), 'extra-large': localize('超大', 'Extra large'),
    calendar: localize('日历', 'Calendar'), schedule: localize('日程', 'Schedule'), overdue: localize('过期', 'Overdue'),
    today: localize('今天', 'Today'), week: localize('本周', 'Week'), month: localize('本月', 'Month')
  }
  return labels[String(value)] || String(value)
}
const createdDescription = (kindZh: string, kindEn: string, name: string): string =>
  formatLocalized('已新建{kind}{name}', 'Created {kind} {name}', { kind: localize(kindZh, kindEn), name })
const deletedDescription = (kindZh: string, kindEn: string, name: string): string =>
  formatLocalized('{kind}{name}已经彻底删除', '{kind} {name} was permanently deleted', { kind: localize(kindZh, kindEn), name })
const propertyDescription = (kindZh: string, kindEn: string, name: string, propertyZh: string, propertyEn: string, change: string): string =>
  formatLocalized('{kind}{name}的{property}{change}', '{property} for {kind} {name} {change}', {
    kind: localize(kindZh, kindEn), name, property: localize(propertyZh, propertyEn), change
  })
const settingDescription = (settingZh: string, settingEn: string, before: string, after: string): string =>
  formatLocalized('{setting}{change}', '{setting} {change}', { setting: localize(settingZh, settingEn), change: arrow(before, after) })
const positionLabel = (value: number): string => formatLocalized('第 {position} 位', 'position {position}', { position: value + 1 })

function changedEntries<T extends { id: string }>(before: T[], after: T[]): Array<{ before?: T; after?: T }> {
  const beforeMap = new Map(before.map((item) => [item.id, item]))
  const afterMap = new Map(after.map((item) => [item.id, item]))
  return [...new Set([...beforeMap.keys(), ...afterMap.keys()])]
    .filter((id) => beforeMap.get(id) !== afterMap.get(id))
    .map((id) => ({ before: beforeMap.get(id), after: afterMap.get(id) }))
}

export function describeOperation(before: UndoableState, after: UndoableState): string {
  if (before.projects !== after.projects) {
    const changes = changedEntries(before.projects, after.projects)
    const added = changes.find((change) => !change.before && change.after)?.after
    const removed = changes.find((change) => change.before && !change.after)?.before
    if (added) return createdDescription('项目', 'project', titleOf(added.title, '未命名项目', 'Untitled project', added.titleAutoGenerated))
    if (removed) return deletedDescription('项目', 'Project', titleOf(removed.title, '未命名项目', 'Untitled project', removed.titleAutoGenerated))
    const change = changes.find((item) => item.before && item.after && (item.before.deletedAt !== item.after.deletedAt
      || item.before.archivedAt !== item.after.archivedAt || item.before.title !== item.after.title)) || changes[0]
    if (change?.before && change.after) {
      const name = titleOf(change.after.title, '未命名项目', 'Untitled project', change.after.titleAutoGenerated)
      if (projectStatusLabel(change.before) !== projectStatusLabel(change.after)) return propertyDescription('项目', 'project', name, '状态', 'Status', arrow(projectStatusLabel(change.before), projectStatusLabel(change.after)))
      if (change.before.title !== change.after.title) return settingDescription('项目名称', 'Project name', titleOf(change.before.title, '未命名项目', 'Untitled project', change.before.titleAutoGenerated), name)
      if (change.before.color !== change.after.color) return propertyDescription('项目', 'project', name, '颜色', 'Color', arrow(change.before.color, change.after.color))
      if (change.before.sort !== change.after.sort) return propertyDescription('项目', 'project', name, '位置', 'Position', arrow(positionLabel(change.before.sort), positionLabel(change.after.sort)))
    }
    const projectOrder = (items: Project[]): string => items.sort((a, b) => a.sort - b.sort).map((item) => localizeGeneratedName(item.title, item.titleAutoGenerated)).join(localize('、', ', '))
    return formatLocalized('项目顺序已经从“{before}”调整为“{after}”', 'Project order changed from “{before}” to “{after}”', { before: projectOrder([...before.projects]), after: projectOrder([...after.projects]) })
  }
  if (before.tags !== after.tags) {
    const changes = changedEntries(before.tags, after.tags)
    const added = changes.find((change) => !change.before && change.after)?.after
    const removed = changes.find((change) => change.before && !change.after)?.before
    if (added) return createdDescription('标签', 'tag', titleOf(added.title, '未命名标签', 'Untitled tag', added.titleAutoGenerated))
    if (removed) return deletedDescription('标签', 'Tag', titleOf(removed.title, '未命名标签', 'Untitled tag', removed.titleAutoGenerated))
    const change = changes.find((item) => item.before && item.after && (item.before.deletedAt !== item.after.deletedAt
      || item.before.title !== item.after.title)) || changes[0]
    if (change?.before && change.after) {
      const name = titleOf(change.after.title, '未命名标签', 'Untitled tag', change.after.titleAutoGenerated)
      if (Boolean(change.before.deletedAt) !== Boolean(change.after.deletedAt)) return propertyDescription('标签', 'tag', name, '状态', 'Status', arrow(change.before.deletedAt ? localize('已取消', 'Canceled') : localize('正常', 'Active'), change.after.deletedAt ? localize('已取消', 'Canceled') : localize('正常', 'Active')))
      if (change.before.title !== change.after.title) return settingDescription('标签名称', 'Tag name', titleOf(change.before.title, '未命名标签', 'Untitled tag', change.before.titleAutoGenerated), name)
      if (change.before.parentId !== change.after.parentId) {
        const beforeParent = before.tags.find((tag) => tag.id === change.before?.parentId)
        const afterParent = after.tags.find((tag) => tag.id === change.after?.parentId)
        return propertyDescription('标签', 'tag', name, '上级', 'Parent', arrow(titleOf(beforeParent?.title, '无', 'None', beforeParent?.titleAutoGenerated), titleOf(afterParent?.title, '无', 'None', afterParent?.titleAutoGenerated)))
      }
      if (change.before.sort !== change.after.sort) return propertyDescription('标签', 'tag', name, '位置', 'Position', arrow(positionLabel(change.before.sort), positionLabel(change.after.sort)))
    }
    return localize('标签的顺序或层级已经调整好了', 'Tag order or hierarchy was updated')
  }
  if (before.boards !== after.boards) {
    const beforeBoards = new Map(before.boards.map((board) => [board.id, board]))
    const afterBoards = new Map(after.boards.map((board) => [board.id, board]))
    const beforeCards = new Map(before.boards.flatMap((board) => board.cards.map((card) => [card.id, card] as const)))
    const afterCards = new Map(after.boards.flatMap((board) => board.cards.map((card) => [card.id, card] as const)))
    const addedBoard = [...afterBoards].find(([id]) => !beforeBoards.has(id))?.[1]
    const removedBoard = [...beforeBoards].find(([id]) => !afterBoards.has(id))?.[1]
    if (addedBoard) return createdDescription('看板', 'board', titleOf(addedBoard.title, '未命名看板', 'Untitled board', addedBoard.titleAutoGenerated))
    if (removedBoard) return deletedDescription('看板', 'Board', titleOf(removedBoard.title, '未命名看板', 'Untitled board', removedBoard.titleAutoGenerated))
    const boardChange = [...beforeBoards].map(([id, board]) => ({ before: board, after: afterBoards.get(id) }))
      .find((change) => change.after && change.before !== change.after && change.before.cards === change.after.cards)
    if (boardChange?.after) {
      if (boardChange.before.status !== boardChange.after.status) {
        return propertyDescription('看板', 'board', titleOf(boardChange.after.title, '未命名看板', 'Untitled board', boardChange.after.titleAutoGenerated), '状态', 'Status', arrow(boardStatusLabel(boardChange.before), boardStatusLabel(boardChange.after)))
      }
      const name = titleOf(boardChange.after.title, '未命名看板', 'Untitled board', boardChange.after.titleAutoGenerated)
      if (boardChange.before.title !== boardChange.after.title) return settingDescription('看板名称', 'Board name', titleOf(boardChange.before.title, '未命名看板', 'Untitled board', boardChange.before.titleAutoGenerated), name)
      if (boardChange.before.projectId !== boardChange.after.projectId) {
        return propertyDescription('看板', 'board', name, '所属项目', 'Project', arrow(projectTitleById(before, boardChange.before.projectId), projectTitleById(after, boardChange.after.projectId)))
      }
      if (JSON.stringify(boardChange.before.filter) !== JSON.stringify(boardChange.after.filter)) return propertyDescription('看板', 'board', name, '状态筛选', 'Status filter', arrow(filterLabel(boardChange.before.filter), filterLabel(boardChange.after.filter)))
      if (boardChange.before.executionMode !== boardChange.after.executionMode) return propertyDescription('看板', 'board', name, '执行方式', 'Execution mode', arrow(boardChange.before.executionMode === 'serial' ? localize('顺序执行', 'Serial') : localize('并行执行', 'Parallel'), boardChange.after.executionMode === 'serial' ? localize('顺序执行', 'Serial') : localize('并行执行', 'Parallel')))
      if (boardChange.before.height !== boardChange.after.height) return propertyDescription('看板', 'board', name, '高度', 'Height', arrow(boardChange.before.height === null ? localize('默认', 'Default') : `${Math.round(boardChange.before.height)} px`, boardChange.after.height === null ? localize('默认', 'Default') : `${Math.round(boardChange.after.height)} px`))
      if (boardChange.before.color !== boardChange.after.color) return propertyDescription('看板', 'board', name, '颜色', 'Color', arrow(boardChange.before.color, boardChange.after.color))
      return propertyDescription('看板', 'board', name, '位置', 'Position', arrow(positionLabel(boardChange.before.sort), positionLabel(boardChange.after.sort)))
    }
    const addedCards = [...afterCards].filter(([id]) => !beforeCards.has(id)).map(([, card]) => card)
    const removedCards = [...beforeCards].filter(([id]) => !afterCards.has(id)).map(([, card]) => card)
    if (addedCards.length) return addedCards.length === 1
      ? createdDescription('卡片', 'card', titleOf(addedCards[0].title, '无标题', 'Untitled', addedCards[0].titleAutoGenerated))
      : formatLocalized('已新增 {count} 张卡片，其中包括{name}', 'Added {count} cards, including {name}', { count: addedCards.length, name: titleOf(addedCards[0].title, '无标题', 'Untitled', addedCards[0].titleAutoGenerated) })
    if (removedCards.length) return removedCards.length === 1
      ? deletedDescription('卡片', 'Card', titleOf(removedCards[0].title, '无标题', 'Untitled', removedCards[0].titleAutoGenerated))
      : formatLocalized('已彻底删除 {count} 张卡片，其中包括{name}', 'Permanently deleted {count} cards, including {name}', { count: removedCards.length, name: titleOf(removedCards[0].title, '无标题', 'Untitled', removedCards[0].titleAutoGenerated) })
    const cardChanges = [...beforeCards].map(([id, card]) => ({ before: card, after: afterCards.get(id) }))
      .filter((change): change is { before: BoardCard; after: BoardCard } => Boolean(change.after && change.before !== change.after))
    const change = cardChanges.find((item) => item.before.status !== item.after.status || item.before.title !== item.after.title
      || item.before.boardId !== item.after.boardId) || cardChanges[0]
    if (change) {
      const { before: previous, after: current } = change
      const name = titleOf(current.title, '无标题', 'Untitled', current.titleAutoGenerated)
      if (previous.status !== current.status) {
        const affected = cardChanges.length > 1 ? formatLocalized('；同时影响 {count} 张关联卡片', '; also affected {count} related card(s)', { count: cardChanges.length - 1 }) : ''
        return `${propertyDescription('卡片', 'card', name, '状态', 'Status', arrow(cardStatusLabels[previous.status](), cardStatusLabels[current.status]()))}${affected}`
      }
      if (previous.title !== current.title) return settingDescription('卡片名称', 'Card name', titleOf(previous.title, '无标题', 'Untitled', previous.titleAutoGenerated), name)
      if (previous.kind !== current.kind) return propertyDescription('卡片', 'card', name, '类型', 'Type', arrow(previous.kind === 'note' ? localize('笔记', 'Note') : localize('任务', 'Task'), current.kind === 'note' ? localize('笔记', 'Note') : localize('任务', 'Task')))
      if (previous.noteArchivedAt !== current.noteArchivedAt) return propertyDescription('笔记', 'note', name, '归档状态', 'Archive status', arrow(previous.noteArchivedAt ? localize('已归档', 'Archived') : localize('正常', 'Active'), current.noteArchivedAt ? localize('已归档', 'Archived') : localize('正常', 'Active')))
      if (previous.boardId !== current.boardId) {
        return propertyDescription('卡片', 'card', name, '所属看板', 'Board', arrow(boardTitleById(before, previous.boardId), boardTitleById(after, current.boardId)))
      }
      if (previous.flagged !== current.flagged) return propertyDescription('卡片', 'card', name, '重要标记', 'Important flag', arrow(enabledLabel(previous.flagged), enabledLabel(current.flagged)))
      if (previous.repeatEnabled !== current.repeatEnabled || previous.repeatInterval !== current.repeatInterval || previous.repeatUnit !== current.repeatUnit) return propertyDescription('卡片', 'card', name, '重复规则', 'Recurrence', arrow(repeatLabel(previous), repeatLabel(current)))
      if (previous.availableAt !== current.availableAt) return propertyDescription('卡片', 'card', name, '开始时间', 'Start time', arrow(dateTimeLabel(previous.availableAt), dateTimeLabel(current.availableAt)))
      if (previous.dueAt !== current.dueAt) return propertyDescription('卡片', 'card', name, '截止时间', 'Due time', arrow(dateTimeLabel(previous.dueAt), dateTimeLabel(current.dueAt)))
      if (JSON.stringify(previous.tagIds) !== JSON.stringify(current.tagIds)) return propertyDescription('卡片', 'card', name, '标签', 'Tags', arrow(tagListLabel(before, previous.tagIds), tagListLabel(after, current.tagIds)))
      if (previous.content !== current.content) return propertyDescription('卡片', 'card', name, '内容', 'Content', arrow(valuePreview(previous.content), valuePreview(current.content)))
      if (previous.isDirectory !== current.isDirectory) return propertyDescription('卡片', 'card', name, '类型', 'Type', arrow(previous.isDirectory ? localize('目录卡片', 'Directory card') : localize('普通卡片', 'Regular card'), current.isDirectory ? localize('目录卡片', 'Directory card') : localize('普通卡片', 'Regular card')))
      if (previous.childMode !== current.childMode) return propertyDescription('卡片', 'card', name, '子卡片执行方式', 'Child-card execution mode', arrow(previous.childMode === 'serial' ? localize('顺序执行', 'Serial') : localize('并行执行', 'Parallel'), current.childMode === 'serial' ? localize('顺序执行', 'Serial') : localize('并行执行', 'Parallel')))
      if (previous.sort !== current.sort) return propertyDescription('卡片', 'card', name, '位置', 'Position', arrow(positionLabel(previous.sort), positionLabel(current.sort)))
      return formatLocalized('卡片{name}的设置已经更新', 'Settings for card {name} were updated', { name })
    }
    return localize('调整顺序', 'Reordered items')
  }
  if (JSON.stringify(before.tagViewSettings) !== JSON.stringify(after.tagViewSettings)) {
    const projectId = [...new Set([...Object.keys(before.tagViewSettings), ...Object.keys(after.tagViewSettings)])]
      .find((id) => JSON.stringify(before.tagViewSettings[id]) !== JSON.stringify(after.tagViewSettings[id])) || ''
    const project = after.projects.find((item) => item.id === projectId) || before.projects.find((item) => item.id === projectId)
    const previous = before.tagViewSettings[projectId]
    const current = after.tagViewSettings[projectId]
    const projectName = titleOf(project?.title, '未知项目', 'Unknown project', project?.titleAutoGenerated)
    if (!previous || !current) return propertyDescription('项目', 'project', projectName, '视图配置', 'View configuration', arrow(previous ? localize('已设置', 'Configured') : localize('无', 'None'), current ? localize('已设置', 'Configured') : localize('无', 'None')))
    const beforeViews = new Map(previous.views.map((view) => [view.id, view]))
    const afterViews = new Map(current.views.map((view) => [view.id, view]))
    const added = current.views.find((view) => !beforeViews.has(view.id))
    const removed = previous.views.find((view) => !afterViews.has(view.id))
    if (added) return formatLocalized('已在项目{project}中新建标签视图{view}', 'Created tag view {view} in project {project}', { project: projectName, view: titleOf(added.title, '未命名', 'Untitled', added.titleAutoGenerated) })
    if (removed) return formatLocalized('已从项目{project}中取消标签视图{view}', 'Canceled tag view {view} from project {project}', { project: projectName, view: titleOf(removed.title, '未命名', 'Untitled', removed.titleAutoGenerated) })
    if (previous.activeViewId !== current.activeViewId) {
      const viewTitle = (id: string | null): string => { const view = id ? afterViews.get(id) || beforeViews.get(id) : undefined; return titleOf(view?.title, '任务视图', 'Task view', view?.titleAutoGenerated) }
      return propertyDescription('项目', 'project', projectName, '当前显示的视图', 'Active view', arrow(viewTitle(previous.activeViewId), viewTitle(current.activeViewId)))
    }
    const changed = current.views.find((view) => JSON.stringify(beforeViews.get(view.id)) !== JSON.stringify(view))
    const old = changed ? beforeViews.get(changed.id) : undefined
    if (changed && old) {
      const viewName = titleOf(changed.title, '未命名', 'Untitled', changed.titleAutoGenerated)
      if (old.title !== changed.title) return settingDescription('标签视图名称', 'Tag-view name', titleOf(old.title, '未命名', 'Untitled', old.titleAutoGenerated), viewName)
      if (old.pinned !== changed.pinned) return propertyDescription('标签视图', 'tag view', viewName, '顶部固定', 'Pin to top', arrow(enabledLabel(old.pinned), enabledLabel(changed.pinned)))
      if (JSON.stringify(old.statuses) !== JSON.stringify(changed.statuses)) return propertyDescription('标签视图', 'tag view', viewName, '状态筛选', 'Status filter', arrow(filterLabel(old.statuses), filterLabel(changed.statuses)))
      if (old.mergeRepeats !== changed.mergeRepeats) return propertyDescription('标签视图', 'tag view', viewName, '合并重复', 'Merge repeats', arrow(enabledLabel(old.mergeRepeats), enabledLabel(changed.mergeRepeats)))
    }
    if (previous.statusViewWaitingMergeRepeats !== current.statusViewWaitingMergeRepeats) return settingDescription('状态视图“等待中”的“合并重复”', 'Merge repeats in the Waiting status view', enabledLabel(previous.statusViewWaitingMergeRepeats), enabledLabel(current.statusViewWaitingMergeRepeats))
    return formatLocalized('项目{project}的视图顺序或高度已经调整好了', 'View order or height for project {project} was updated', { project: projectName })
  }
  if (JSON.stringify(before.themeSettings) !== JSON.stringify(after.themeSettings)) {
    const themeTitle = (state: UndoableState, id: string): string => id === 'default' ? localize('默认主题', 'Default theme')
      : id === 'apple-glass' ? localize('Apple 毛玻璃', 'Apple Glass')
        : state.themeSettings.themes.find((theme) => theme.id === id)?.title || localize('自定义主题', 'Custom theme')
    if (before.themeSettings.activeThemeId !== after.themeSettings.activeThemeId) return settingDescription('应用主题', 'Active theme', themeTitle(before, before.themeSettings.activeThemeId), themeTitle(after, after.themeSettings.activeThemeId))
    const added = after.themeSettings.themes.find((theme) => !before.themeSettings.themes.some((item) => item.id === theme.id))
    const removed = before.themeSettings.themes.find((theme) => !after.themeSettings.themes.some((item) => item.id === theme.id))
    if (added) return formatLocalized('已新建自定义主题{name}', 'Created custom theme {name}', { name: titleOf(added.title, '未命名', 'Untitled') })
    if (removed) return formatLocalized('已取消自定义主题{name}', 'Canceled custom theme {name}', { name: titleOf(removed.title, '未命名', 'Untitled') })
    const changed = after.themeSettings.themes.find((theme) => JSON.stringify(before.themeSettings.themes.find((item) => item.id === theme.id)) !== JSON.stringify(theme))
    return changed ? formatLocalized('自定义主题{name}的配色和样式已经更新好了', 'Colors and styles for custom theme {name} were updated', { name: titleOf(changed.title, '未命名', 'Untitled') }) : localize('当前主题的样式已经更新好了', 'The current theme styles were updated')
  }
  if (JSON.stringify(before.boardDisplaySettings) !== JSON.stringify(after.boardDisplaySettings)) {
    const id = [...new Set([...Object.keys(before.boardDisplaySettings), ...Object.keys(after.boardDisplaySettings)])]
      .find((key) => before.boardDisplaySettings[key] !== after.boardDisplaySettings[key]) || ''
    return propertyDescription('看板', 'board', boardTitleById(after, id), '父卡片状态筛选', 'Parent-card status filter', arrow(parentDisplayLabel(before.boardDisplaySettings[id]), parentDisplayLabel(after.boardDisplaySettings[id])))
  }
  if (JSON.stringify(before.displaySettings) !== JSON.stringify(after.displaySettings)) {
    const labels: Record<keyof BoardState['displaySettings'], string> = {
      language: localize('界面语言', 'Interface language'), boardColumns: localize('每行看板列数', 'Board columns per row'),
      boardWidth: localize('看板宽度', 'Board width'), customBoardLayoutEnabled: localize('自定义看板布局', 'Custom board layout'),
      customBoardLayout: localize('自定义看板布局参数', 'Custom board layout parameters'), boardHeight: localize('看板最大高度', 'Maximum board height'),
      fontSize: localize('字体大小', 'Font size'), dockTimerEnabled: localize('Dock 推进提示', 'Dock focus indicator'),
      statusBarTimerEnabled: localize('状态栏推进提示', 'Menu bar focus indicator'),
      inAppFocusBannerEnabled: localize('应用内 Banner 推进提示', 'In-app focus banner')
    }
    const key = (Object.keys(labels) as Array<keyof BoardState['displaySettings']>)
      .find((item) => JSON.stringify(before.displaySettings[item]) !== JSON.stringify(after.displaySettings[item]))
    if (key === 'customBoardLayout') return localize('自定义看板布局参数已经更新', 'Custom board layout parameters were updated')
    return key ? formatLocalized('{setting}{change}', '{setting} {change}', { setting: labels[key], change: arrow(simpleValueLabel(before.displaySettings[key]), simpleValueLabel(after.displaySettings[key])) }) : localize('显示设置已经更新', 'Display settings were updated')
  }
  if (JSON.stringify(before.inboxSettings) !== JSON.stringify(after.inboxSettings)) {
    const key = (Object.keys(after.inboxSettings) as Array<keyof BoardFilter>).find((item) => before.inboxSettings[item] !== after.inboxSettings[item])
    return key ? formatLocalized('收件箱中“{status}”状态的显示{change}', 'Display of “{status}” cards in Inbox {change}', { status: filterStatusLabel(key), change: arrow(enabledLabel(before.inboxSettings[key]), enabledLabel(after.inboxSettings[key])) }) : localize('收件箱筛选已经更新', 'Inbox filters were updated')
  }
  if (JSON.stringify(before.importantSettings) !== JSON.stringify(after.importantSettings)) {
    const key = (Object.keys(after.importantSettings) as Array<keyof BoardFilter>).find((item) => before.importantSettings[item] !== after.importantSettings[item])
    return key ? formatLocalized('重要页面中“{status}”状态的显示{change}', 'Display of “{status}” cards on Important {change}', { status: filterStatusLabel(key), change: arrow(enabledLabel(before.importantSettings[key]), enabledLabel(after.importantSettings[key])) }) : localize('重要页面筛选已经更新', 'Important-page filters were updated')
  }
  if (JSON.stringify(before.focusSettings) !== JSON.stringify(after.focusSettings)) return settingDescription('推进番茄时长', 'Focus duration', formatLocalized('{value} 分钟', '{value} minutes', { value: before.focusSettings.durationMinutes }), formatLocalized('{value} 分钟', '{value} minutes', { value: after.focusSettings.durationMinutes }))
  if (JSON.stringify(before.scheduleSettings) !== JSON.stringify(after.scheduleSettings)) {
    const labels: Record<keyof BoardState['scheduleSettings'], string> = {
      defaultStartTime: localize('普通卡片默认开始时间', 'Default start time for regular cards'), defaultDueTime: localize('普通卡片默认截止时间', 'Default due time for regular cards'), repeatDefaultStartTime: localize('重复卡片默认开始时间', 'Default start time for recurring cards'),
      repeatHourlyStartMinute: localize('小时重复任务开始分钟', 'Start minute for hourly recurring tasks'), repeatHourlyDurationMinutes: localize('小时重复任务执行时长', 'Duration for hourly recurring tasks'),
      repeatLongDurationHours: localize('天、周、月重复任务执行时长', 'Duration for daily, weekly, and monthly recurring tasks'), repeatEarlyCompletionLimit: localize('允许提前结束的数量', 'Allowed early completions')
    }
    const key = (Object.keys(labels) as Array<keyof BoardState['scheduleSettings']>).find((item) => before.scheduleSettings[item] !== after.scheduleSettings[item])
    return key ? formatLocalized('{setting}{change}', '{setting} {change}', { setting: labels[key], change: arrow(simpleValueLabel(before.scheduleSettings[key]), simpleValueLabel(after.scheduleSettings[key])) }) : localize('卡片时间与重复规则设置已经更新', 'Card timing and recurrence settings were updated')
  }
  if (JSON.stringify(before.shortcuts) !== JSON.stringify(after.shortcuts)) {
    const labels: Record<keyof BoardState['shortcuts'], string> = { inbox: localize('快速添加到收件箱', 'Quick add to Inbox'), inboxView: localize('进入收件箱', 'Open Inbox'), projectTabs: localize('切换标签页', 'Switch tabs'), projectViews: localize('切换项目视图', 'Switch project views'), planTabs: localize('切换计划标签', 'Switch Plan tabs'), boards: localize('进入项目主页', 'Open project home'), important: localize('进入重要页面', 'Open Important'), habits: localize('进入习惯页面', 'Open Habits'), tags: localize('进入 Tag 页面', 'Open Tags'), settings: localize('进入设置页面', 'Open Settings'), plan: localize('进入计划页面', 'Open Plan'), search: localize('搜索', 'Search'), visitHistory: localize('打开足迹', 'Open visit history'), projectFocus: localize('打开聚焦', 'Open project focus'), syncWorkspace: localize('同步当前空间', 'Sync current workspace'), globalFocus: localize('开始全局推进', 'Start global focus'), newSiblingCard: localize('在上方新增同级卡片', 'Add sibling card above'), newChildCard: localize('新增子卡片', 'Add child card'), editCardContent: localize('编辑卡片内容', 'Edit card content'), undo: localize('撤回', 'Undo'), redo: localize('重做', 'Redo') }
    const key = (Object.keys(labels) as Array<keyof BoardState['shortcuts']>).find((item) => before.shortcuts[item] !== after.shortcuts[item])
    return key ? formatLocalized('“{action}”的快捷键{change}', 'Shortcut for “{action}” {change}', { action: labels[key], change: arrow(before.shortcuts[key], after.shortcuts[key]) }) : localize('快捷键设置已经更新', 'Shortcut settings were updated')
  }
  if (JSON.stringify(before.pageFilterSettings) !== JSON.stringify(after.pageFilterSettings)) {
    const previous = before.pageFilterSettings
    const current = after.pageFilterSettings
    if (previous.scheduleTab !== current.scheduleTab) return settingDescription('计划页面', 'Plan page', simpleValueLabel(previous.scheduleTab), simpleValueLabel(current.scheduleTab))
    if (previous.calendarView !== current.calendarView) return settingDescription('日历显示范围', 'Calendar range', simpleValueLabel(previous.calendarView), simpleValueLabel(current.calendarView))
    if (JSON.stringify(previous.mergeRepeats) !== JSON.stringify(current.mergeRepeats)) {
      const key = (Object.keys(current.mergeRepeats) as Array<keyof typeof current.mergeRepeats>).find((item) => previous.mergeRepeats[item] !== current.mergeRepeats[item])
      const labels = { important: localize('重要页面', 'Important page'), overdue: localize('过期页面', 'Overdue page'), tags: localize('Tag 页面', 'Tags page'), calendar: localize('日历页面', 'Calendar page'), schedule: localize('日程页面', 'Schedule page') }
      return key ? formatLocalized('{page}的“合并重复”{change}', '“Merge repeats” on {page} {change}', { page: labels[key], change: arrow(enabledLabel(previous.mergeRepeats[key]), enabledLabel(current.mergeRepeats[key])) }) : localize('合并重复设置已经更新', 'Merge-repeat settings were updated')
    }
    if (JSON.stringify(previous.childDisplaySettings) !== JSON.stringify(current.childDisplaySettings)) {
      const id = [...new Set([...Object.keys(previous.childDisplaySettings), ...Object.keys(current.childDisplaySettings)])]
        .find((key) => JSON.stringify(previous.childDisplaySettings[key]) !== JSON.stringify(current.childDisplaySettings[key])) || ''
      const card = after.boards.flatMap((board) => board.cards).find((item) => item.id === id)
      return propertyDescription('父卡片', 'parent card', titleOf(card?.title, '无标题', 'Untitled', card?.titleAutoGenerated), '子卡片状态筛选', 'Child-card status filter', arrow(filterLabel(previous.childDisplaySettings[id] || { waiting: false, staged: false, in_progress: false, done: false, abandoned: false, deleted: false }), filterLabel(current.childDisplaySettings[id] || { waiting: false, staged: false, in_progress: false, done: false, abandoned: false, deleted: false })))
    }
    if (previous.selectedTagId !== current.selectedTagId) {
      const oldTag = before.tags.find((item) => item.id === previous.selectedTagId)
      const newTag = after.tags.find((item) => item.id === current.selectedTagId)
      return settingDescription('当前标签', 'Current tag', oldTag ? titleOf(oldTag.title, '未命名标签', 'Untitled tag', oldTag.titleAutoGenerated) : localize('未选择', 'Not selected'), newTag ? titleOf(newTag.title, '未命名标签', 'Untitled tag', newTag.titleAutoGenerated) : localize('未选择', 'Not selected'))
    }
    const projectFilters: Array<[keyof Pick<PageFilterSettings, 'calendarProjectIds' | 'scheduleProjectIds' | 'overdueProjectIds' | 'importantProjectIds' | 'statisticsProjectIds' | 'tagProjectIds'>, string]> = [
      ['calendarProjectIds', localize('日历页面', 'Calendar page')], ['scheduleProjectIds', localize('日程页面', 'Schedule page')], ['overdueProjectIds', localize('过期页面', 'Overdue page')], ['importantProjectIds', localize('重要页面', 'Important page')], ['statisticsProjectIds', localize('统计页面', 'Statistics page')], ['tagProjectIds', localize('Tag 页面', 'Tags page')]
    ]
    const projectFilter = projectFilters.find(([key]) => JSON.stringify(previous[key]) !== JSON.stringify(current[key]))
    if (projectFilter) return formatLocalized('{page}显示的项目{change}', 'Projects shown on {page} {change}', { page: projectFilter[1], change: arrow(projectListLabel(before, previous[projectFilter[0]]), projectListLabel(after, current[projectFilter[0]])) })
    const statusFilters: Array<[keyof Pick<PageFilterSettings, 'calendarFilter' | 'scheduleFilter' | 'overdueFilter' | 'tagFilter'>, string]> = [
      ['calendarFilter', localize('日历页面', 'Calendar page')], ['scheduleFilter', localize('日程页面', 'Schedule page')], ['overdueFilter', localize('过期页面', 'Overdue page')], ['tagFilter', localize('Tag 页面', 'Tags page')]
    ]
    const statusFilter = statusFilters.find(([key]) => JSON.stringify(previous[key]) !== JSON.stringify(current[key]))
    if (statusFilter) return formatLocalized('{page}显示的卡片状态{change}', 'Card statuses shown on {page} {change}', { page: statusFilter[1], change: arrow(filterLabel(previous[statusFilter[0]]), filterLabel(current[statusFilter[0]])) })
    const importantFlags: Array<[keyof Pick<PageFilterSettings, 'calendarFlaggedOnly' | 'scheduleFlaggedOnly' | 'overdueFlaggedOnly'>, string]> = [
      ['calendarFlaggedOnly', localize('日历页面', 'Calendar page')], ['scheduleFlaggedOnly', localize('日程页面', 'Schedule page')], ['overdueFlaggedOnly', localize('过期页面', 'Overdue page')]
    ]
    const importantFlag = importantFlags.find(([key]) => previous[key] !== current[key])
    if (importantFlag) return formatLocalized('{page}的“仅显示重要卡片”{change}', '“Important cards only” on {page} {change}', { page: importantFlag[1], change: arrow(enabledLabel(previous[importantFlag[0]]), enabledLabel(current[importantFlag[0]])) })
    if (JSON.stringify(previous.search) !== JSON.stringify(current.search)) return localize('搜索筛选已经按当前选择更新好了', 'Search filters were updated')
    return localize('页面筛选已经按当前选择更新好了', 'Page filters were updated')
  }
  return localize('应用设置已经更新好了', 'Application settings were updated')
}

export function operationMergeKey(before: UndoableState, after: UndoableState, knownCardIds: readonly string[] = []): string {
  const changedIds = <T extends { id: string }>(left: T[], right: T[]): string[] => {
    const leftMap = new Map(left.map((item) => [item.id, item]))
    const rightMap = new Map(right.map((item) => [item.id, item]))
    return [...new Set([...leftMap.keys(), ...rightMap.keys()])]
      .filter((id) => leftMap.get(id) !== rightMap.get(id)).sort()
  }
  const projectIds = changedIds(before.projects, after.projects)
  if (projectIds.length) return `projects:${projectIds.join(',')}`
  const tagIds = changedIds(before.tags, after.tags)
  if (tagIds.length) return `tags:${tagIds.join(',')}`
  if (knownCardIds.length) return `cards:${[...new Set(knownCardIds)].sort().join(',')}`
  const beforeBoards = new Map(before.boards.map((board) => [board.id, board]))
  const afterBoards = new Map(after.boards.map((board) => [board.id, board]))
  const affectedBoardIds = [...new Set([...beforeBoards.keys(), ...afterBoards.keys()])]
    .filter((id) => beforeBoards.get(id)?.cards !== afterBoards.get(id)?.cards)
  const changedCardIds = new Set<string>()
  for (const boardId of affectedBoardIds) {
    const left = beforeBoards.get(boardId)?.cards || []
    const right = afterBoards.get(boardId)?.cards || []
    const aligned = left.length === right.length && left.every((card, index) => card.id === right[index]?.id)
    if (aligned) {
      for (let index = 0; index < left.length; index += 1) {
        if (left[index] !== right[index]) changedCardIds.add(left[index].id)
      }
      continue
    }
    const leftById = new Map(left.map((card) => [card.id, card]))
    const rightById = new Map(right.map((card) => [card.id, card]))
    for (const id of new Set([...leftById.keys(), ...rightById.keys()])) {
      if (leftById.get(id) !== rightById.get(id)) changedCardIds.add(id)
    }
  }
  if (changedCardIds.size) return `cards:${[...changedCardIds].sort().join(',')}`
  const boardIds = [...new Set([...beforeBoards.keys(), ...afterBoards.keys()])].filter((id) => {
    const left = beforeBoards.get(id)
    const right = afterBoards.get(id)
    return left !== right && (!left || !right || left.cards === right.cards)
  }).sort()
  if (boardIds.length) return `boards:${boardIds.join(',')}`
  const reorderedCardBoardIds = affectedBoardIds.filter((id) => {
    const left = beforeBoards.get(id)
    const right = afterBoards.get(id)
    if (!left || !right || left.cards === right.cards || left.cards.length !== right.cards.length) return false
    return left.cards.some((card, index) => card.id !== right.cards[index]?.id)
  }).sort()
  if (reorderedCardBoardIds.length) return `card-order:${reorderedCardBoardIds.join(',')}`
  if (JSON.stringify(before.tagViewSettings) !== JSON.stringify(after.tagViewSettings)) return 'tag-view-settings'
  if (JSON.stringify(before.themeSettings) !== JSON.stringify(after.themeSettings)) return 'theme-settings'
  if (JSON.stringify(before.boardDisplaySettings) !== JSON.stringify(after.boardDisplaySettings)) return 'board-display-settings'
  if (JSON.stringify(before.pageFilterSettings) !== JSON.stringify(after.pageFilterSettings)) return 'page-filter-settings'
  return 'application-settings'
}
