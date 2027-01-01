// Ignore empty Markdown paragraphs before alignment, retaining original line numbers.
function comparisonLines(markdown: string) {
  const text: string[] = []
  const numbers: number[] = []
  markdown.split(/\r\n?|\n/).forEach((line, index) => {
    const normalized = line.replace(/&(?:amp;)*(?:nbsp|#0*160|#x0*a0);|\u00a0/gi, ' ').trimEnd()
    if (!normalized) return
    text.push(normalized)
    numbers.push(index + 1)
  })
  return { text, numbers }
}

type Change = { kind: 'same' | 'added' | 'removed'; text: string }

// Align unchanged lines first, then refine changed ranges by grapheme.
// Bound the total LCS work across both passes for large pastes and rewrites.
export type Row = { left?: number; right?: number; changes: Change[]; group: number }
export function compareNoteText(before: string, after: string) {
  const previous = comparisonLines(before)
  const current = comparisonLines(after)
  const rows: Row[] = []
  let left = 0
  let right = 0
  let groups = 0
  let result: Change[] = []
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const chars = (s: string) => Array.from(segmenter.segment(s), part => part.segment)
  let budget = 2_000_000
  function emit(kind: Change['kind'], text: string) {
    if (!text) return
    const last = result[result.length - 1]
    if (last?.kind === kind) last.text += text
    else result.push({ kind, text })
  }
  function align(a: string[], b: string[], lines: boolean) {
    let i = 0
    let n = a.length
    let m = b.length
    while (i < n && i < m && a[i] === b[i]) i++
    function same(from: number, to: number) {
      if (!lines) return emit('same', a.slice(from, to).join(''))
      for (let k = from; k < to; k++) {
        rows.push({ left: previous.numbers[left++], right: current.numbers[right++], group: 0, changes: [{ kind: 'same', text: a[k] }] })
      }
    }
    same(0, i)
    while (n > i && m > i && a[n - 1] === b[m - 1]) { n--; m-- }
    let j = i
    const start = i
    const stride = m - start + 1
    const size = (n - start + 1) * stride
    const index = (x: number, y: number) => (x - start) * stride + y - start
    function changed(x: number, y: number) {
      if (!lines) {
        emit('removed', a.slice(i, x).join(''))
        emit('added', b.slice(j, y).join(''))
        return
      }
      if (x === i && y === j) return
      groups++
      for (let k = 0; k < Math.max(x - i, y - j); k++) {
        const oldText = i + k < x ? a[i + k] : undefined
        const newText = j + k < y ? b[j + k] : undefined
        result = []
        if (oldText && newText && oldText.length + newText.length <= 32000 && budget > 0) {
          align(chars(oldText), chars(newText), false)
        } else {
          emit('removed', oldText ?? '')
          emit('added', newText ?? '')
        }
        rows.push({ left: oldText === undefined ? undefined : previous.numbers[left++],
          right: newText === undefined ? undefined : current.numbers[right++], changes: result, group: groups })
      }
    }
    if (n > i && m > j && size <= budget) {
      budget -= size
      const lengths = new Uint32Array(size)
      for (let x = n - 1; x >= start; x--) {
        for (let y = m - 1; y >= start; y--) {
          const k = index(x, y)
          lengths[k] = a[x] === b[y] ? lengths[k + stride + 1] + 1
            : Math.max(lengths[k + stride], lengths[k + 1])
        }
      }
      let x = i
      let y = j
      while (x < n && y < m) {
        if (a[x] === b[y]) {
          if (x !== i || y !== j) changed(x, y)
          same(x, x + 1)
          i = ++x
          j = ++y
        } else if (lengths[index(x + 1, y)] >= lengths[index(x, y + 1)]) x++
        else y++
      }
    }
    changed(n, m)
    same(n, a.length)
  }
  align(previous.text, current.text, true)
  return { rows, groups }
}
