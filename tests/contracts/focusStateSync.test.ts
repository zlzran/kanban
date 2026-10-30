import assert from 'node:assert/strict'
import test from 'node:test'
import { createFocusStateSync } from '../../src/main/system/focusStateSync'

test('focus display clears immediately while persistence remains ordered', async () => {
  const events: string[] = []
  let releaseRunningSave: (() => void) | undefined
  let markRunningSaveStarted: (() => void) | undefined
  const runningSaveBlocked = new Promise<void>((resolve) => { releaseRunningSave = resolve })
  const runningSaveStarted = new Promise<void>((resolve) => { markRunningSaveStarted = resolve })
  const sync = createFocusStateSync(
    (value) => events.push(`display:${value === null ? 'clear' : 'running'}`),
    async (value) => {
      const state = value === null ? 'clear' : 'running'
      events.push(`save:start:${state}`)
      if (value !== null) {
        markRunningSaveStarted?.()
        await runningSaveBlocked
      }
      events.push(`save:end:${state}`)
    }
  )

  const running = sync({ running: true })
  await runningSaveStarted
  const stopped = sync(null)

  assert.deepEqual(events, [
    'display:running',
    'save:start:running',
    'display:clear'
  ])

  releaseRunningSave?.()
  await Promise.all([running, stopped])
  assert.deepEqual(events, [
    'display:running',
    'save:start:running',
    'display:clear',
    'save:end:running',
    'save:start:clear',
    'save:end:clear'
  ])
})
