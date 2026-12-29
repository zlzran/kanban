import { useLayoutEffect, useRef } from 'react'
import { captureWorkspaceGuard, holdRecurrenceRule, trackRecurrenceCommit } from '../platform/electronWorkspaceRepository'
import { nextMinuteRepeatStartValue } from '../domain/cardLifecycle'

type Draft = { base: BoardCard; value: BoardCard }
type Session = {
  id: string
  draft?: Draft
  active: () => boolean
  release?: () => void
}

export function useRecurrenceEditor(card: BoardCard | null, commit: (base: BoardCard, patch: Partial<BoardCard>) => Promise<boolean>, close: () => void) {
  const session = useRef<Session | null>(null)
  const save = useRef(commit)
  const dismiss = useRef(close)
  useLayoutEffect(() => { save.current = commit; dismiss.current = close })

  function finish(): void {
    const current = session.current
    if (!current) return
    session.current = null
    const { draft, release } = current
    if (!draft || !current.active()) { release?.(); return }
    const { base, value } = draft
    const patch = Object.fromEntries((Object.keys(value) as Array<keyof BoardCard>)
      .filter(key => JSON.stringify(value[key]) !== JSON.stringify(base[key]))
      .map(key => [key, value[key]])) as Partial<BoardCard>
    if (!Object.keys(patch).length) { release?.(); return }
    // Time spent configuring a new minute schedule is not a missed slot.
    if (value.repeatEnabled && value.repeatUnit === 'minute' && (!base.repeatEnabled
      || base.repeatUnit !== 'minute' || patch.repeatStart || patch.repeatInterval)) {
      patch.repeatStart = nextMinuteRepeatStartValue(value.repeatStart ? new Date(value.repeatStart).getSeconds() : 0)
    }
    const write = trackRecurrenceCommit(base.id, save.current(base, patch))
    void write.then(release, error => {
      release?.()
      console.error('保存重复设置失败', error)
    })
  }

  useLayoutEffect(() => {
    if (!card || card.kind !== 'task' || card.repeatInstance) return
    session.current = { id: card.id, active: captureWorkspaceGuard(),
      release: card.repeatEnabled ? holdRecurrenceRule(card.id) : undefined }
    const flush = () => {
      if (!session.current?.draft) return
      finish()
      dismiss.current()
    }
    window.addEventListener('yishankanban:flush-before-close', flush)
    return () => {
      window.removeEventListener('yishankanban:flush-before-close', flush)
      finish()
    }
  }, [card?.id])

  return { session }
}
