export type FocusBannerTargetType = 'global' | 'project' | 'board' | 'card'

export function formatFocusBannerTarget(
  targetType: FocusBannerTargetType,
  targetTitle: string | null,
  language: 'zh-CN' | 'en'
): string {
  if (language === 'en') {
    const target = targetType === 'global'
      ? 'Global'
      : `${({ project: 'Project', board: 'Kanban', card: 'Card' } as const)[targetType]}_${targetTitle || ''}`
    return `Focus target: ${target}`
  }

  const target = targetType === 'global'
    ? '全局'
    : `${({ project: '项目', board: '看板', card: '卡片' } as const)[targetType]}_${targetTitle || ''}`
  return `推进目标：${target}`
}
