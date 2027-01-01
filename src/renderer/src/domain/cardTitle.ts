export function hasCardText(value: string): boolean {
  return /[^\s\u200B]/u.test(value)
}
