// SG-03 measures the whole workload separately from the receipt invariant.
// A short smoke run must not be mistaken for a full capacity qualification.
export function receiptReport(log, steps) {
  const samples = [...log.matchAll(/QA_RECEIPTS (\d+) (\d+) (\{.*\})/g)]
    .map(([, step, pass, data]) => ({step:Number(step), pass:Number(pass), ...JSON.parse(data)}))
  const metrics = ['Receipts','Ranges','Commands','Events','Objects','Cloud','Indexes','Live']
  const checkpoints = [...new Set([10,1000,10000,steps].filter(n => n <= steps))]
  const base = samples[0]
  const complete = base?.step === 0 && base.pass === 0 &&
    samples.length === 1 + checkpoints.length * 2 &&
    samples.every(s => metrics.every(k => Number.isSafeInteger(s[k]) && s[k] >= 0)) &&
    checkpoints.every((step,i) => {
      const a = samples[2*i+1], b = samples[2*i+2]
      return a.step === step && b.step === step && a.pass === 1 && b.pass === 2 &&
        metrics.every(k => a[k] === b[k]) && a.Receipts === base.Receipts && a.Ranges === base.Ranges + 1
    })
  const slopes = samples.filter(s=>s.pass===2).map((s,i,rows)=>{
    const prev = rows[i-1] ?? base
    return {step:s.step,...Object.fromEntries(metrics.map(k=>[k,(s[k]-prev[k])/(s.step-prev.step)]))}
  })
  const full = complete && steps >= 100000
  // Compare the last two decades after warmup, without requiring identical
  // SQLite page boundaries. Test local and remote storage independently.
  const linear = full ? ['Commands','Events','Objects','Cloud','Indexes','Live'].filter(k=>{
    const a = slopes.find(s=>s.step===10000)?.[k]
    const b = slopes.find(s=>s.step===100000)?.[k]
    return a > 0 && b >= a/2
  }) : []
  const status = !complete ? '采样不完整' : !full ? '短测' : linear.length ? '未达标' : '通过'
  return {samples, slopes, linear, status, complete, observations:[
    '### SG-03 双端确认与增长检查', '',
    '|编辑次数|维护轮次|明细回执|进度区间|命令|事件|对象|对象字节|索引字节|已用页字节|',
    '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...samples.map(s=>'|'+[s.step,s.pass,...metrics.map(k=>s[k])].join('|')+'|'),
    '', '本地数值为两个临时库之和，对象使用隔离内存存储。两轮均执行交换、应用和 WAL 检查点。',
    '', '**SG-03 '+status+'**'+(linear.length?'　持续增长项为 '+linear.join('、'):''),
    ...slopes.map(s=>`- 截至 ${s.step} 次，最近区间平均每次编辑新增回执 ${s.Receipts.toFixed(3)} 条、已用页 ${s.Live.toFixed(2)} 字节、对象 ${s.Cloud.toFixed(2)} 字节。`)
  ]}
}
