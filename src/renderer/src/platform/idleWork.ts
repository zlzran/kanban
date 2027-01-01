type Priority = 'navigation' | 'statistics'
type Work = { slice: () => Promise<boolean>; priority: Priority; stopped: boolean }
const pending = new Set<Work>()
const events = ['pointerdown', 'pointermove', 'keydown', 'input', 'wheel', 'scroll', 'visibilitychange']
let owners = 0
let running = false
let timer: number | undefined
let idle: number | undefined
let navigationBurst = 0
let quietAfter = 0

function cancel() {
  if (timer !== undefined) window.clearTimeout(timer)
  if (idle !== undefined) window.cancelIdleCallback(idle)
  timer = idle = undefined
}

function interaction() {
  quietAfter = performance.now() + 300
  // Pointer movement only updates the deadline. No per-event timer churn.
  if (document.hidden) cancel()
  else schedule()
}

function schedule() {
  if (running || timer !== undefined || idle !== undefined || !pending.size || document.hidden) return
  timer = window.setTimeout(() => {
    timer = undefined
    if (document.hidden || !pending.size) return
    if (performance.now() < quietAfter) return schedule()
    idle = window.requestIdleCallback(deadline => {
      idle = undefined
      const scheduling = (navigator as Navigator & { scheduling?: { isInputPending?: () => boolean } }).scheduling
      if (document.hidden || !pending.size) return
      if (performance.now() < quietAfter || scheduling?.isInputPending?.() || deadline.timeRemaining() < 5) {
        quietAfter = Math.max(quietAfter, performance.now() + 50)
        return schedule()
      }
      const preferred = navigationBurst < 2 ? 'navigation' : 'statistics'
      const jobs = [...pending]
      const work = jobs.find(item => item.priority === preferred) ?? jobs[0]
      pending.delete(work)
      navigationBurst = work.priority === 'navigation' ? navigationBurst + 1 : 0
      running = true
      void run(work)
    })
  }, Math.max(0, Math.ceil(quietAfter - performance.now())))
}

async function run(work: Work) {
  try {
    if (await work.slice() && !work.stopped) pending.add(work)
  } catch (error) {
    console.error('Idle read failed', error)
  } finally {
    running = false
    schedule()
  }
}

// One shared dispatcher. An in-flight read may already have a foreground
// consumer. Stop suppresses subsequent slices without cancelling that read.
export function scheduleIdleWork(slice: Work['slice'], priority: Priority = 'statistics') {
  const work = { slice, priority, stopped: false }
  if (++owners === 1) {
    for (const name of events) document.addEventListener(name, interaction, { capture: true, passive: true })
    interaction()
  }
  return {
    request() {
      if (work.stopped) return
      pending.add(work)
      schedule()
    },
    stop() {
      if (work.stopped) return
      work.stopped = true
      pending.delete(work)
      if (!pending.size) cancel()
      if (--owners === 0) {
        navigationBurst = 0
        for (const name of events) document.removeEventListener(name, interaction, true)
      }
    }
  }
}
