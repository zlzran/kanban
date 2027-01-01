export function formatFocusHours(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0h'
  const tenths = Math.round(minutes / 6)
  return tenths ? `${tenths / 10}h` : '<0.1h'
}

export function formatFocusTime(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0m'
  if (minutes < 1) return '<1m'
  const total = Math.round(minutes)
  const hours = Math.floor(total / 60)
  const rest = total % 60
  return hours ? `${hours}h${rest ? ' ' + rest + 'm' : ''}` : `${rest}m`
}

export function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

export function formatFocusDecimal(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 0.1) return '0'
  return value.toFixed(1)
}

export function formatDue(value: string): { text: string; overdue: boolean } {
  const date = new Date(value)
  const today = new Date()
  const isToday = date.getFullYear() === today.getFullYear()
    && date.getMonth() === today.getMonth()
    && date.getDate() === today.getDate()
  const isCurrentYear = date.getFullYear() === today.getFullYear()
  const text = isToday
    ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    : `${isCurrentYear ? '' : `${String(date.getFullYear() % 100).padStart(2, '0')}/`}${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
  return {
    text,
    overdue: date.getTime() < Date.now()
  }
}

export function calculateFocusCredit(
  durationMs: number,
  remainingMs: number
): {
  elapsedMinutes: number
  pomodoros: number
} {
  const safeDuration = Math.max(1, durationMs)
  const elapsedMs = Math.min(
    safeDuration,
    Math.max(0, safeDuration - Math.max(0, remainingMs))
  )
  const elapsedMinutes = elapsedMs / 60_000
  const pomodoros = Math.min(1, Math.max(0, elapsedMs / safeDuration))
  return { elapsedMinutes, pomodoros }
}

export function createDockIconDataUrl(label = ''): string {
  if (!label) return ''
  const canvas = document.createElement('canvas')
  canvas.width = 512
  canvas.height = 512
  const context = canvas.getContext('2d')
  if (!context) return ''
  const gradient = context.createLinearGradient(58, 38, 455, 474)
  gradient.addColorStop(0, '#59d4c4')
  gradient.addColorStop(0.55, '#35bead')
  gradient.addColorStop(1, '#1e9f91')
  context.fillStyle = gradient
  context.beginPath()
  context.roundRect(10, 10, 492, 492, 126)
  context.fill()
  context.fillStyle = '#fbfbf9'
  context.textAlign = 'center'
  context.textBaseline = 'alphabetic'
  const paused = label.startsWith('Ⅱ')
  const [minutes = '00', seconds = '00'] = label.replace(/^Ⅱ/, '').split(':')
  context.font = '800 226px -apple-system, BlinkMacSystemFont, sans-serif'
  const minuteWidth = context.measureText(minutes).width
  if (minuteWidth > 454) {
    context.font = `800 ${Math.floor((226 * 454) / minuteWidth)}px -apple-system, BlinkMacSystemFont, sans-serif`
  }
  context.fillText(minutes, 256, 270)
  context.globalAlpha = 0.92
  context.font = '750 150px -apple-system, BlinkMacSystemFont, sans-serif'
  context.fillText(seconds, 256, 438)
  if (paused) {
    const playCircleFilledPath = new Path2D('M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448 448-200.6 448-448S759.4 64 512 64zm144.1 454.9L437.7 677.8a8.02 8.02 0 01-12.7-6.5V353.7a8 8 0 0112.7-6.5L656.1 506a7.9 7.9 0 010 12.9z')
    const iconSize = 336
    const iconScale = iconSize / 896
    context.save()
    context.globalAlpha = 1
    context.fillStyle = 'rgba(10, 82, 73, .86)'
    context.beginPath()
    context.arc(256, 256, iconSize / 2, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = 'rgba(255, 255, 255, .97)'
    context.translate((512 - iconSize) / 2 - 64 * iconScale, (512 - iconSize) / 2 - 64 * iconScale)
    context.scale(iconScale, iconScale)
    context.fill(playCircleFilledPath)
    context.restore()
  }
  return canvas.toDataURL('image/png')
}
