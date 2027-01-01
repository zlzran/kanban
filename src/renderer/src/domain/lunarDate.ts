const digits = '一二三四五六七八九十'
let formatter: Intl.DateTimeFormat | undefined

/** Use the same local calendar day as the Gregorian grid, including near midnight. */
export function lunarDate(date: Date): { month: string; full: string; compact: string } {
  formatter ??= new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' })
  const parts = formatter.formatToParts(date)
  const month = parts.find(part => part.type === 'month')!.value
  const day = Number(parts.find(part => part.type === 'day')!.value)
  const name = day === 20 ? '二十' : day === 30 ? '三十'
    : (day <= 10 ? '初' : day < 20 ? '十' : '廿') + digits[(day - 1) % 10]
  return { month, full: month + name, compact: day === 1 ? month : name }
}
