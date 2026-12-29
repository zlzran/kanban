import {test} from 'node:test'
import assert from 'node:assert/strict'
import {receiptReport} from './qa-receipts.mjs'

function fixture(growth = {}) {
  return [0,10,1000,10000,100000].flatMap(step => (step?[1,2]:[0]).map(pass => {
    const sample = {Receipts:4,Ranges:step ? 1 : 0,Commands:10,Events:10,Objects:4,Cloud:1000,Indexes:4096,Live:8192}
    for (const [key,rate] of Object.entries(growth)) sample[key] += rate * step
    return 'QA_RECEIPTS '+step+' '+pass+' '+JSON.stringify(sample)
  })).join('\n')
}
test('requires both settled samples at every checkpoint', () => {
  assert.equal(receiptReport(fixture(),100000).status,'通过')
  assert.equal(receiptReport(fixture().split('\n').slice(0,-1).join('\n'),100000).complete,false)
  assert.equal(receiptReport(fixture({Receipts:1}),100000).complete,false)
  assert.equal(receiptReport(fixture().split('\n').slice(0,5).join('\n'),1000).status,'短测')
})
test('bounded receipts alone cannot pass the full capacity gate', () => {
  for (const key of ['Commands','Events','Objects','Cloud','Live','Indexes']) {
    const r = receiptReport(fixture({[key]:1}),100000)
    assert.equal(r.status,'未达标')
    assert.deepEqual(r.linear,[key])
  }
})
