const fs = require('node:fs')
const log = text => fs.appendFileSync('qa-result.txt', text + '\n')
module.exports = class {
  onBegin(_, suite) { log('Discovered ' + suite.allTests().length) }
  onTestEnd(test, result) {
    log(result.status + ' ' + require('node:path').basename(test.location.file) + ':' + test.location.line + ' ' + test.title)
    for (const e of result.errors) log(require('node:util').stripVTControlCharacters(e.message || '').slice(0,2000))
  }
  onEnd(result) { log(result.status) }
}
