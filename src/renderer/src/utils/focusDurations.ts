const commonDurations = [10, 15, 20, 25, 30, 40, 45, 60, 90, 120]

// Keep an existing selection visible without changing the saved preference.
export function focusDurationOptions(current: number): readonly number[] {
  return commonDurations.includes(current) ? commonDurations : [...commonDurations, current].sort((a, b) => a - b)
}
