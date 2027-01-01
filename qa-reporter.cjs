const fs = require('node:fs')
const log = text => fs.appendFileSync('qa-result.txt', text + '\n')
module.exports = class {
  onBegin(_, suite) { log('Discovered ' + suite.allTests().length) }
  onTestEnd(test, result) {
    log(result.status + ' ' + require('node:path').basename(test.location.file) + ':' + test.location.line + ' ' + test.title)
    if (result.errors.length) {
      const flatten = steps => steps.flatMap(s => [s,...flatten(s.steps)])
      const steps = flatten(result.steps).filter(s => s.location && s.location.file.includes('spec.ts'))
      for (const s of steps.slice(-3)) log('step ' + s.location.line + ' ' + s.title.slice(0,130))
    }
    for (const e of result.errors) log(require('node:util').stripVTControlCharacters(e.message || '').slice(0,2000))
  }
  onEnd(result) { log(result.status) }
}
