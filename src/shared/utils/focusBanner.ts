export type FocusBannerTargetType = 'global' | 'project' | 'board' | 'card'

export function formatFocusBannerHeading(
  targetType: FocusBannerTargetType,
  running: boolean,
  language: 'zh-CN' | 'en'
): string {
  const scope = language === 'en'
    ? ({ global: 'Global', project: 'Project', board: 'Kanban', card: 'Card' } as const)[targetType]
    : ({ global: '全局', project: '项目', board: '看板', card: '卡片' } as const)[targetType]
  if (language === 'en') {
    return running ? `${scope} focus in progress` : `${scope} focus paused`
  }
  return running ? `正在进行${scope}推进` : `${scope}推进已暂停`
}

export function focusBannerTargetTitle(targetType: FocusBannerTargetType, targetTitle: string | null): string | null {
  return targetType === 'global' ? null : targetTitle
}
