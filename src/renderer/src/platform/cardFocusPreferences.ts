// Device-local, scoped to the selected workspace. Only store mode and minutes.
export async function cardFocusPreferences(cardId: string) {
  const { workspaceId } = await window.api.getDatabaseInfo()
  const key = 'card-focus:' + JSON.stringify([workspaceId, cardId])
  let saved: { minutes: number; countUp: boolean } | null = null
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    if (Number.isInteger(value?.minutes) && value.minutes >= 10 && value.minutes <= 120 && typeof value.countUp === 'boolean') saved = value
  } catch { /* Use defaults when local preferences are unavailable. */ }
  return { saved, write(value: NonNullable<typeof saved>) {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch { /* A preference failure must not interrupt the timer. */ }
  } }
}
