import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import './render-privacy.mjs'

const read = path => readFileSync(path, 'utf8')
const json = path => JSON.parse(read(path))
const base = 'docs/launch/'
const store = base + 'store/'
const pricing = json('build/storefronts.json')
assert.deepEqual(json(store + 'prices.json'), pricing)
const catalog = json('native/ios/YishanKanbanIOS/Localizable.xcstrings').strings
const placeholders = s => s.match(/%[\d.]*[a-z]*[d@f]/g) || []
for (const [key, value] of Object.entries(catalog)) {
  for (const locale of ['en', 'zh-Hans']) {
    const unit = value.localizations[locale]?.stringUnit
    assert.ok(unit?.value && unit.state === 'translated', key)
    assert.deepEqual(placeholders(key), placeholders(unit.value), key)
    if (locale === 'en') assert.doesNotMatch(unit.value, /[\u4e00-\u9fff]/, key)
  }
}
const ids = []
let copy = '# 移山看板 · 商店字段与内购文案\n\n首发版本，联系邮箱和线上网址暂留空。审核备注共用一份，建议粘贴英文版。\n'
const limits = {name:30,subtitle:30,promotionalText:170,description:4000,keywords:100,reviewNotes:4000}
for (const [platform, {bundle,unlock}] of Object.entries(pricing.platforms)) {
  ids.push(unlock, ...pricing.prices.CHN[platform + 'Tips'].map((_,i) => bundle + '.tip.' + (i+1)))
  for (const locale of ['zh-Hans','en-US']) {
    const d = json(store + (platform === 'mac' ? 'mac' : 'ios') + '-' + locale + '.json')
    assert.equal(d.bundle, bundle)
    assert.equal(d.locale, locale)
    copy += '\n## ' + d.platform + ' · ' + locale + ' · ' + d.version + '\n\n' + bundle + '\n'
    for (const [field,limit] of Object.entries(limits)) {
      const n = field === 'keywords' ? Buffer.byteLength(d[field]) : [...d[field]].length
      assert.ok(n && n <= limit, field + ' ' + n)
      copy += '\n### ' + field + '\n\n' + d[field] + '\n'
    }
  }
}
const purchases = json(store + 'purchases.json')
assert.deepEqual(purchases.map(p => p.id), ids)
copy += '\n## 内购本地化\n'
for (const p of purchases) {
  copy += '\n### ' + p.id + ' · ' + p.type + '\n'
  for (const lang of ['zh','en']) {
    const name = p[lang+'Name'], desc = p[lang+'Description']
    assert.ok(name.length >= 2 && name.length <= 30 && desc.length && desc.length <= 45,p.id)
    copy += '\n' + name + ' — ' + desc + '\n'
  }
  copy += '\n' + p.reviewNotes + '\n'
}
if (process.argv.includes('--check')) assert.equal(read(store+'copy.md'),copy)
else writeFileSync(store+'copy.md',copy)
for (const lang of ['zh','en']) {
  assert.ok(read(base+'index.html').includes('privacy-'+lang+'.html'))
  for (const [file,width,height] of [
    [lang+'.png',1440,900],[lang+'-today.png',1440,900],
    ...['projects','now','important'].map(s => ['iphone-'+lang+'-'+s+'.jpg',1320,2868]),
    ['ipad-'+lang+'.jpg',2064,2752]
  ]) {
    const info = execFileSync('sips',['-g','pixelWidth','-g','pixelHeight','-g','hasAlpha',base+file],{encoding:'utf8'})
    for (const expected of ['pixelWidth: '+width,'pixelHeight: '+height,'hasAlpha: no']) assert.ok(info.includes(expected),file)
  }
}
console.log(Object.keys(catalog).length, 'localized keys, 4 listings,', ids.length, 'purchases, 12 screenshots. Public URLs and contact details pending.')
