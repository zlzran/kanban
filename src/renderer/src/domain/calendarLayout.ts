/** Pixel intervals include the minimum readable height, so even short tasks
 * participate in collision detection. Adjacent intervals can reuse a lane. */
interface TimedEntry {
  id: string
  dueAt: string
  endAt?: string
  card?: { repeatInstance?: boolean }
}

export const calendarHourHeight = 80
const minimumHeight = 36
const minimumLaneWidth = 108

export const calendarLaneCapacity = (width: number) => Math.max(1, Math.floor(width / minimumLaneWidth))

export function layoutCalendarTimeEntries<T extends TimedEntry>(entries: T[], columnWidth: number) {
  const capacity = calendarLaneCapacity(columnWidth)
  const layouts: { entry: T; top: number; height: number; lane: number; lanes: number }[] = []
  const hidden = new Map<number, T[]>()
  const priority = (entry: T): number =>
    (entry.card ? entry.card.repeatInstance ? 2 : 0 : 4) + (entry.endAt ? 0 : 1)
  const positions = entries.map(entry => {
    const anchor = new Date(entry.dueAt)
    const top = (anchor.getHours() * 60 + anchor.getMinutes() + anchor.getSeconds() / 60) * calendarHourHeight / 60
    const height = entry.endAt
      ? Math.max(minimumHeight, (Date.parse(entry.endAt) - anchor.getTime()) * calendarHourHeight / 3600000)
      : minimumHeight
    return { entry, top, height }
  }).sort((a, b) => a.top - b.top || priority(a.entry) - priority(b.entry) || a.entry.id.localeCompare(b.entry.id))

  const ends: number[] = []
  let groupStart = 0
  let groupEnd = 0
  const finishGroup = (): void => {
    for (let i = groupStart; i < layouts.length; i++) layouts[i].lanes = ends.length
    groupStart = layouts.length
    ends.length = 0
  }
  for (const item of positions) {
    if (item.top >= groupEnd) finishGroup()
    let lane = ends.findIndex(end => end <= item.top)
    if (lane < 0) lane = ends.length
    if (lane >= capacity) {
      const slot = Math.floor(item.top / (calendarHourHeight / 2))
      const overflow = hidden.get(slot) ?? []
      overflow.push(item.entry)
      hidden.set(slot, overflow)
      continue
    }
    ends[lane] = item.top + item.height
    groupEnd = Math.max(groupEnd, ends[lane])
    layouts.push({ ...item, lane, lanes: 1 })
  }
  finishGroup()
  const overflows = Array.from(hidden, ([slot, entries]) => ({
    top: slot * calendarHourHeight / 2, count: entries.length, entries
  }))
  return { layouts, overflows }
}
