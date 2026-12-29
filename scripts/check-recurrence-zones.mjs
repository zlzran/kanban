import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Derive the reference from the production Mac code. Never open a workspace.
const result = await build({ entryPoints: ['src/shared/utils/datetime.ts'], bundle: true,
  write: false, format: 'esm', platform: 'node' })
const { nextRepeatOccurrence, storedRecurrencePolicy } = await import(
  'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
const all = process.argv.includes('--all')
const zones = all ? Intl.supportedValuesOf('timeZone') : ['America/New_York', 'America/Santiago',
  'America/Nuuk', 'Europe/Berlin', 'Australia/Lord_Howe', 'Africa/Cairo', 'Asia/Shanghai']
const day = 86_400_000
const work = mkdtempSync(join(tmpdir(), 'yishan-recurrence-'))
const path = join(work, 'cases.jsonl')
const fd = openSync(path, 'w')
const previous = process.env.TZ

function checkDay(zone, noon) {
  const year = noon.getFullYear(), month = noon.getMonth(), date = noon.getDate()
  const key = new Date(Date.UTC(year, month, date)).toISOString().slice(0, 10)
  const end = storedRecurrencePolicy(JSON.stringify({ date: key })).through.getTime()
  const after = new Date(year, month, date - 1, 12)
  // Some tzdata versions agree on the day but disagree on the hour of a change.
  const offsets = Array.from({ length: 49 }, (_, index) =>
    new Date(+noon + (index - 24) * 3_600_000).getTimezoneOffset())
  const rows = []
  for (let minute = 0; minute < 1440; minute += all ? 15 : 30) {
    const start = new Date(year, month, date - 8, 0, minute)
    const expected = ['day', 'week', 'month'].map(repeatUnit => {
      const rule = { repeatUnit, repeatInterval: 1, repeatWeekdays: [noon.getDay()], repeatMonthDays: [date] }
      return nextRepeatOccurrence(rule, start, after).getTime()
    })
    rows.push([+start, ...expected, start.getTimezoneOffset()])
  }
  writeSync(fd, JSON.stringify({ zone, key, noon: +noon, after: +after, end, offsets, rows }) + '\n')
}

try {
  try {
    for (const zone of zones) {
      process.env.TZ = zone
      const first = all ? 2015 : 2026, last = all ? 2040 : 2026
      let prior
      for (let at = Date.UTC(first, 0, 1, 12); at < Date.UTC(last + 1, 0, 1, 12); at += day) {
        const utc = new Date(at)
        const noon = new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate(), 12)
        if (!prior || prior.getTimezoneOffset() !== noon.getTimezoneOffset()) {
          if (prior) checkDay(zone, prior)
          checkDay(zone, noon)
        }
        prior = noon
      }
    }
  } finally {
    closeSync(fd)
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
  const test = spawnSync('go', ['test', './internal/workspace', '-count=1', '-run', '^TestMacCalendarDates$', '-v'],
    { cwd: 'kernel', stdio: 'inherit', env: { ...process.env, YISHAN_RECURRENCE_CASES: path } })
  if (test.error) throw test.error
  process.exitCode = test.status ?? 1
} finally {
  rmSync(work, { recursive: true, force: true })
}
