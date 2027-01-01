import type { CardMutationBatch } from '../../shared/types'

export type KernelTaskBatch = Pick<CardMutationBatch, 'patches' | 'creates' | 'positions'> & {
  prependInbox?: boolean
  positionVersions?: Record<string, number>
}
