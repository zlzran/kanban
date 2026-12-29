// Run npm run test:contracts first. Never opens a configured workspace.
const { DatabaseSync } = require('node:sqlite')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setDatabase } = require('../.contract-test-dist/src/main/storage/connection')
const { ensureSchema } = require('../.contract-test-dist/src/main/storage/schema')
const reader = require('../.contract-test-dist/src/main/storage/reader')
const { buildHistoryMutationBatch } = require('../.contract-test-dist/src/renderer/src/domain/historyPersistence')
const { cardFixture } = require('../.contract-test-dist/tests/contracts/cardFixture')
const { workspaceRepository, resetWorkspaceWriteCache } = require('../.contract-test-dist/src/renderer/src/platform/electronWorkspaceRepository')
const writer = require('../.contract-test-dist/src/main/storage/writer')
const { execFileSync } = require('node:child_process')
function catalog(path) {
  return JSON.parse(execFileSync(join(__dirname, '../build/native/yishankanban-kernel'), ['--workspace',path,'--catalog'],{maxBuffer:64*1024*1024}))
}
const samples = 30
async function measure(fn) {
  const ms = []
  for (let i = -5; i < samples; i++) {
    const start = performance.now()
    await fn()
    if (i >= 0) ms.push(performance.now() - start)
  }
  ms.sort((a,b) => a-b)
  return [ms[14], ms[28]].map(n => +n.toFixed(4))
}
async function run(size) {
  const dir = mkdtempSync(join(tmpdir(), 'yishan-bench-'))
  const db = new DatabaseSync(join(dir, 'test.sqlite'))
  try {
    ensureSchema(db)
    setDatabase(db)
    db.exec("BEGIN; INSERT INTO projects(id,title,color,sort,created_at,updated_at) VALUES('p','P','',0,'2026-01-01','2026-01-01')")
    const board = db.prepare("INSERT INTO boards(id,project_id,title,color,sort,created_at,updated_at) VALUES(?,'p','K','',?,'2026-01-01','2026-01-01')")
    const insert = db.prepare("INSERT INTO cards(id,board_id,title,sort,parent_id,created_at,updated_at) VALUES(?,?,'T',?,?,'2026-01-01','2026-01-01')")
    const boards = []
    for (let i=0; i<size; i+=1000) {
      const id = 'b'+i
      board.run(id,i)
      const cards = []
      for (let j=0; j<1000; j++) {
        const key = 'c'+(i+j)
        const parentId = j%10 >= 8 ? 'c'+(i+j-1) : null
        insert.run(key,id,j,parentId)
        cards.push(cardFixture({id:key,boardId:id,sort:j,parentId}))
      }
      boards.push({id,cards})
    }
    db.exec('COMMIT')
    const first = reader.loadBoardCardPage('b0',null,30)
    assert.equal(first.cards.length,30)
    assert.ok(first.nextCursor)
    const results = {size}
    results.page = await measure(() => assert.equal(reader.loadBoardCardPage('b0',first.nextCursor,30).cards.length,30))
    results.shells = await measure(() => reader.loadProjectBoardShells('p'))
    const before = {projects:[],tags:[],boards}
    const edited = boards[0].cards.slice()
    edited[0] = {...edited[0],title:'changed'}
    const after = {...before,boards:[{...boards[0],cards:edited},...boards.slice(1)]}
    results.edit = await measure(() => assert.equal(buildHistoryMutationBatch(before,after).cards.patches.length,1))
    results.undoDiff = await measure(() => assert.equal(buildHistoryMutationBatch(after,before).cards.patches.length,1))
    for (const count of [1,100,1000]) {
      const cards = edited.slice(0,count)
      const positions = cards.map(({id,boardId,sort,parentId}) => ({id,boardId,sort,parentId}))
      global.window = Object.assign(new EventTarget(), {api:{applyCardMutationBatch:async () => ({cards,deletedIds:[],sourceNoteRevisions:[]})}})
      resetWorkspaceWriteCache()
      results['positions'+count] = await measure(() => workspaceRepository.applyCardMutationBatch({patches:[],creates:[],positions}))
    }
    // Add realistic lifecycle, recurrence, and bound-note rows only after
    // measuring the fixed baseline distribution.
    const fixture = (id, fields = {}) => cardFixture({id,boardId:'b0', ...fields})
    writer.createCards([
      fixture('note',{kind:'note',cardType:'note',contentMode:'note'}),
      fixture('rule',{cardType:'recurrence_rule',repeatEnabled:true}),
      fixture('archived',{status:'archived',lifecycleStatus:'archived'}),
      fixture('deleted',{status:'deleted',lifecycleStatus:'deleted'})
    ])
    writer.createCards([fixture('instance',{parentId:'rule',generatedByRuleId:'rule',repeatInstance:true})])
    writer.saveNoteBlockDocument('note',{
      document:{version:1,documentId:'note',blocks:[{id:'list',type:'task_list',children:[{
        id:'todo',type:'task_list_item',props:{checked:false,boundTaskId:'bound'},
        children:[{id:'text',type:'paragraph',text:'Bound task'}]
      }]}]},
      markdownProjection:'- [ ] Bound task',plainTextProjection:'Bound task',expectedRevision:0,
      createdBoundTasks:[fixture('bound',{sourceNoteId:'note',sourceNoteBlockId:'todo'})]
    })
    const owners = catalog(join(dir,"test.sqlite"))
    const initial = reader.loadInitialBoardState(owners)
    results.initialRows = initial.boards.reduce((n,b) => n + b.cards.length,0)
    assert.ok(results.initialRows > 0 && results.initialRows <= 150)
    results.initialQuery = await measure(() => reader.loadInitialBoardState(owners))
    const cold = []
    for (let i=0; i<3; i++) {
      const start = performance.now()
      execFileSync(process.execPath,[__filename,'--read-only',join(dir,'test.sqlite')])
      cold.push(+(performance.now()-start).toFixed(2))
    }
    results.newProcess = cold
    let seq = 0
    results.sqlEdit = await measure(() => writer.patchCard('c0',{title:'edit'+(++seq)}))
    results.sqlMove = await measure(() => writer.saveCardPositions([
      {id:'c0', boardId:(++seq%2) ? 'b0':'b1000',parentId:null,sort:seq}
    ]))
    results.rssMiB = Math.round(process.memoryUsage().rss/1048576)
    console.log(JSON.stringify(results))
  } finally {
    setDatabase(null)
    db.close()
    rmSync(dir,{recursive:true,force:true})
  }
}
if (process.argv[2] === '--read-only') {
  const db = new DatabaseSync(process.argv[3],{readOnly:true})
  setDatabase(db)
  reader.loadInitialBoardState(catalog(process.argv[3]))
  db.close()
} else (async () => { for (const size of [10000,50000,100000]) await run(size) })().catch(error => {console.error(error);process.exitCode=1})
