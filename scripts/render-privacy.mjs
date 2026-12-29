import { readFileSync, writeFileSync } from 'node:fs'

for (const lang of ['zh', 'en']) {
  const en = lang === 'en'
  const base = 'docs/launch/privacy-' + lang
  const parts = readFileSync(base + '.txt', 'utf8').trim().split(/\n\n+/)
    .map(s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'))
  const html = `<!doctype html>
<html lang="${en ? 'en' : 'zh-CN'}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${parts[0]}</title>
<style>
:root{color-scheme:light dark;font:17px/1.85 system-ui,sans-serif}
body{max-width:43rem;margin:auto;padding:1.5rem 6% 5rem}
nav{display:flex;justify-content:space-between;border-bottom:1px solid #8886;padding-bottom:1rem}
a{color:inherit;text-underline-offset:.25em}
h1{font-size:clamp(1.7rem,5vw,2.35rem);margin:2.5rem 0 0;line-height:1.25}
h1+p{opacity:.75;font-size:.9rem;margin-bottom:2rem}
h2{font-size:1.29rem;margin-top:2rem;line-height:1.4}
</style>
<nav><a href="index.html?lang=${lang}#help">← ${en ? 'Yishan Kanban Support' : '移山看板支持'}</a>
<a href="privacy-${en ? 'zh' : 'en'}.html" lang="${en ? 'zh-CN' : 'en'}">${en ? '简体中文' : 'English'}</a></nav>
<main>
${parts.map((s,i) => {
    const tag = !i ? 'h1' : /^([一二三四五六]、|\d+\. )/.test(s) ? 'h2' : 'p'
    return '<' + tag + '>' + s + '</' + tag + '>'
  }).join('\n')}
</main>
</html>
`
  if (process.argv.includes('--check')) {
    if (html !== readFileSync(base + '.html', 'utf8')) throw Error('Run node scripts/render-privacy.mjs')
  } else writeFileSync(base + '.html', html)
}
