// Only emit known aggregate timings. Never include raw diagnostic output.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const metrics=['board','status','statistics','calendar','search','important','overdue','schedule']
const warnings=[]
const report=['# 工作区副本性能复测','','耗时单位为毫秒。Mac 记录 Electron 操作与桥接调用，iPhone 记录 Swift 模型与内核调用。完成操作在 Mac 测到行消失，在 iPhone 测到模型反馈结束并读回。','','|设备|项目|样本|首个|中位数|最大值|','|---|---|---:|---:|---:|---:|']
for(const [platform,file] of [['Mac',process.argv[2]],['iPhone',process.argv[3]]]){
  const {state,samples}=JSON.parse(readFileSync(file,'utf8'))
  assert.equal(state,'ok')
  const phone=platform==='iPhone'
  const checks={open:1,project:1,preflight:1,postflight:1,completion:3}
  if(phone)Object.assign(checks,{create:3,reopen:3})
  for(const phase of ['idle','busy']){
    for(const key of [...metrics,...(phone?['inbox','habits']:[])]) checks[phase+'.'+key]=key==='board'?20:5
  }
  for(const [key,count] of Object.entries(checks)){
    const v=samples[key]
    assert.ok(Array.isArray(v)&&v.length===count&&v.every(x=>Number.isFinite(x)&&x>=0),platform+' missing '+key)
    const sorted=v.slice().sort((a,b)=>a-b)
    const median=(sorted[Math.floor((count-1)/2)]+sorted[Math.floor(count/2)])/2
    const operation=key.split('.').at(-1)
    const target=({completion:400,create:100,reopen:100,project:200,calendar:300,search:200,statistics:300})[operation]
    if(target && sorted.at(-1)>target){
      const metric=operation==='statistics'?'统计调用（含首次构建）':key
      warnings.push('- '+platform+' '+metric+' 有 '+v.filter(x=>x>target).length+'/'+count+' 次超过 '+target+' 毫秒')
    }
    report.push('|'+[platform,key,count,...[v[0],median,sorted.at(-1)].map(x=>x.toFixed(1))].join('|')+'|')
  }
  if(phone){
    const n=samples.backfill?.[0]
    assert.ok(Number.isSafeInteger(n)&&n>=0)
    report.push('', 'iPhone 后台补算实际返回 '+n+' 张卡片。空闲和后台阶段分开采样。后台阶段包含同步状态检查，未连接正式云端。')
  }
}
report.push('', '## 超出目标的调用', '', '以下按 P1 目标筛查，统计首次构建单列核查。调用耗时不等于点击后的首帧等待时间。', '', ...warnings)
console.log(report.join('\n'))
