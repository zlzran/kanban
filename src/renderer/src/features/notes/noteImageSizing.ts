/** Keep newly inserted images at their intrinsic width without allowing them
 * to overflow the current editor content column. The ratio remains continuous;
 * the 25/50/75/100 actions are presets, not a restriction on initial size. */
export function noteImageInitialRatio(pixelWidth: number, contentWidth: number): number {
  if (!Number.isFinite(pixelWidth) || pixelWidth <= 0 || !Number.isFinite(contentWidth) || contentWidth <= 0) return 1
  return Math.min(1, Math.max(.05, Math.round(pixelWidth / contentWidth * 1_000) / 1_000))
}
