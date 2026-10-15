export function isPrivateProject(projectId: string, privateProjectIds: ReadonlySet<string>): boolean {
  return privateProjectIds.has(projectId)
}

export function privateProjectLabel(language: 'zh-CN' | 'en'): string {
  return language === 'en' ? 'Private project' : '隐私项目'
}
