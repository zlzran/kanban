// Keep the offline Swift and desktop engines on the same pronunciation table.
const {pinyin} = require('pinyin-pro')
const fs = require('node:fs')
const groups = new Map()
for(let n=0x4e00;n<=0x9fff;n++){
  const ch=String.fromCodePoint(n)
  const key=pinyin(ch,{toneType:'none'})
  if(key!==ch) groups.set(key,(groups.get(key)||'')+ch)
}
fs.writeFileSync('kernel/internal/workspace/pinyin.txt',Array.from(groups,entry=>entry.join(' ')).join('\n')+'\n\n'+fs.readFileSync('node_modules/pinyin-pro/LICENSE','utf8'))
