interface QuotaCard { status: string; repeatInstance: boolean }
interface QuotaState {
  projects: Array<{ deletedAt: string | null }>
  boards: Array<{ projectId: string; status: string; cards: QuotaCard[] }>
}

export function countsTowardCardQuota(card: QuotaCard): boolean {
  return card.status !== 'deleted' && !card.repeatInstance
}

export function countWorkspaceProjects(state: Pick<QuotaState, 'projects'>): number {
  return state.projects.filter((project) => !project.deletedAt).length
}

export function countProjectCards(state: Pick<QuotaState, 'boards'>, projectId: string): number {
  return state.boards
    .filter((board) => board.projectId === projectId && board.status !== 'deleted')
    .reduce((total, board) => total + board.cards.filter(countsTowardCardQuota).length, 0)
}
