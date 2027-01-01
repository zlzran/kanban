import type { PermanentDeletionImpact } from '../../../shared/types'
import { INBOX_BOARD_TITLE } from '../../../shared/constants'
import { formatLocalized, localize, localizeGeneratedName } from '../contexts/LanguageContext'

export function deletionImpactBoardName(name: string): string {
  if (!name) return localize('未命名看板', 'Untitled kanban')
  return localizeGeneratedName(name, name === INBOX_BOARD_TITLE)
}

export function cardCountDescription(impact: Pick<PermanentDeletionImpact, 'totalCardCount' | 'uniqueCardCount'>): string {
  return formatLocalized(
    '卡片总数：{total} 张\n去重后卡片数：{unique} 张（重复任务按 1 张计算）',
    'Total cards: {total}\nUnique cards: {unique} (recurring tasks count as one)',
    { total: impact.totalCardCount, unique: impact.uniqueCardCount }
  )
}

export function boardListDescription(impact: PermanentDeletionImpact): string {
  const count = impact.boardCount
  if (!count) return localize('涉及看板：0 个', 'Kanbans affected: 0')
  const names = impact.boardNames.map((name) => `“${deletionImpactBoardName(name)}”`)
    .join(localize('、', ', '))
  return formatLocalized('涉及看板：{count} 个\n{names}', 'Kanbans affected: {count}\n{names}', {
    count,
    names
  })
}
