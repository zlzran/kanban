function words(query: string): string[] {
  return query.split('"').flatMap((part,index) => index % 2 ? [part] : part.split(/\s+/u)).filter(Boolean).slice(0,32)
}

export function excerpt(text: string, query: string, blocks: string[] = []): string {
  const terms = words(query).map(word => word.toLowerCase())
  function first(value: string): number {
    const source = value.toLowerCase()
    return Math.min(...terms.map(word => source.indexOf(word)).filter(index => index >= 0))
  }
  let position = first(text)
  if (!Number.isFinite(position)) {
    for (const block of blocks) {
      position = first(block)
      if (Number.isFinite(position)) { text = block; break }
    }
  }
  const start = Number.isFinite(position) ? Math.max(0,position-12) : 0
  return (start ? '…' : '') + text.slice(start,start+Math.max(180,...terms.map(term => term.length+24))).replace(/[\r\n\t]/g,' ')
}

export function HighlightedText({ text, query }: { text: string; query: string }): React.JSX.Element {
  const terms = words(query).sort((a,b) => b.length-a.length).map(word => word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
  if (!terms.length) return <>{text}</>
  return <>{text.split(new RegExp('('+terms.join('|')+')','iu')).map((part,i) =>
    i%2 ? <mark className="search-match" key={i}>{part}</mark> : part)}</>
}
