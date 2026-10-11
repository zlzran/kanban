import { existsSync } from 'node:fs'
import { getDatabaseInfo } from '../storage/connection'
import { loadBoardCardPage, loadProjectBoardShells } from '../storage/reader'
import type { BoardCardPage } from '../../shared/types'
import { startKernel } from './kernelProcess'

function comparablePage(page: { kanbanId: string; cards: BoardCardPage['cards']; rootCount: number; nextCursor: BoardCardPage['nextCursor'] }): BoardCardPage {
  return { boardId: page.kanbanId, cards: page.cards, rootCount: page.rootCount, nextCursor: page.nextCursor }
}

export async function runKernelShadowRead(executable: string): Promise<void> {
  if (!existsSync(executable)) throw new Error('Kernel executable is unavailable')
  const running = await startKernel(executable, getDatabaseInfo().path)
  try {
    const projects = await running.client.listProjects({ cursor: null, limit: 1 })
    if (!projects.ok) throw new Error('Kernel project read failed')
    const projectId = projects.data.items[0]?.id
    if (!projectId) return
    const kernelShellResult = await running.client.listKanbanShells({ projectId })
    if (!kernelShellResult.ok) throw new Error('Kernel shell read failed')
    const electronShells = loadProjectBoardShells(projectId)
    if (JSON.stringify(kernelShellResult.data.kanbans) !== JSON.stringify(electronShells)) {
      throw new Error('Kernel shell compatibility mismatch')
    }
    const firstKanban = electronShells[0]
    if (!firstKanban) return
    const now = new Date().toISOString()
    const statuses = ['waiting', 'staged', 'in_progress', 'done', 'abandoned'] as const
    const cardTypes = ['task', 'note', 'directory', 'recurrence_rule'] as const
    const electronPage = loadBoardCardPage(firstKanban.id, null, 30, { statuses: [...statuses], cardTypes: [...cardTypes], now })
    const kernelPageResult = await running.client.listRootCards({
      kanbanId: firstKanban.id, cursor: null, limit: 30, statuses: [...statuses], cardTypes: [...cardTypes], now
    })
    if (!kernelPageResult.ok || JSON.stringify(comparablePage(kernelPageResult.data)) !== JSON.stringify(electronPage)) {
      throw new Error('Kernel card compatibility mismatch')
    }
  } finally {
    await running.stop()
  }
}
