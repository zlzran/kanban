// M8 v1. One row per outcome. Changes to the denominator require review.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const suites = 'BusinessParity|BusinessWrites|CompleteOccurrence|QuickInboxReplay|RestoreOwnerRulesAndPurgeTag|WorkflowParity|ProvisionParity|PrivacyPasswordTransfer'.split('|')
const results = execFileSync('go',['test','./mobilebridge','-run',`^Test(${suites.join('|')})$`,'-count=1','-v'],{
  cwd:'kernel', encoding:'utf8'
})
for (const suite of suites) {
  assert(results.includes('--- PASS: Test' + suite + ' ('), 'Missing successful Test' + suite)
}
const read = file => readFileSync(file, 'utf8')
const ops = JSON.parse(read('contracts/kernel/v1/schema.json'))['x-operations']
const dispatch = read('kernel/internal/dispatch/dispatch.go').split('func CallContext(')[1]
const sources = 'native/ios/YishanKanbanKernelContract/Sources/'
const swift = read(sources + 'YishanKanbanKernelContract/KernelTransport.swift')
const ios = ['WorkspaceModel','S3Sync'].map(file => read(sources + 'YishanKanbanIOSFeatures/YishanKanban' + file + '.swift')).join('\n')
const mac = read('src/main/ipc/register.ts') + read('src/main/index.ts')
const runtime = read('src/main/kernel/kernelWriteRuntime.ts')
const sync = read('src/main/sync/runtime.ts') + read('src/main/sync/logicalCheckpointTransport.ts')
const root = 'src/renderer/src/'
const ui = readdirSync(root,{recursive:true}).filter(f=>/\.tsx?$/.test(f) && !f.startsWith('platform/')).map(f=>read(root+f)).join('\n')
const fixture = read('kernel/mobilebridge/business_parity_test.go')
assert.doesNotMatch(ui,/\b(?:expandRepeatCards|createRepeatOccurrenceCard)\s*\(/)
assert.doesNotMatch(ui + ios, /canEndRepeatInstanceEarly\s*\(/)
assert.doesNotMatch(read('src/shared/utils/datetime.ts'), /function (expandRepeatCards|createRepeatOccurrenceCard)\b/)
assert.doesNotMatch(mac,/storage\.(createCards|saveCardPositions|patchBoard|restoreEntity|permanentlyDelete|addQuickInboxCard|addCardReference|removeCardReference|loadNoteDocument|searchNoteReferenceTargets)\s*\(/)
assert.doesNotMatch(read('src/preload/index.ts'),/invoke\(['"]recurrence:/)
// Only explicitly reviewed paths with the same fixture on both transports count.
// Columns: outcome, operation(s), desktop runtime, UI method, desktop client.
const cases = `
浏览项目 listProjects,workspaceCatalog loadWorkspaceCatalog @startup loadWorkspaceCatalog listProjects
新建项目 createProject,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace createProjectWithInbox
编辑项目 patchProject patchProject patchProject patchProject
归档及恢复项目 patchProject saveProjectLifecycle saveProjectLifecycle patchProject patchProject
永久删除项目 deleteProject,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace permanentlyDeleteProject
项目数量限制 mutateWorkspace,patchProject mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace createProjectWithInbox,patchProject
浏览看板 listKanbans loadProjectBoardShells loadProjectBoardShells listKanbanShells
新建看板 createKanban createKanban createBoard createKanban
编辑看板 patchKanban patchKanban patchBoard patchKanban
归档及恢复看板 patchKanban restoreKanban restoreEntity patchKanban patchKanban
永久删除看板 deleteKanban,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace permanentlyDeleteKanban
浏览根卡片 listRootCards loadBoardCardPage loadBoardCardPage listRootCards
浏览子卡片 listChildCards loadChildCards loadCardChildren listChildCards
检查子树完成情况 cardHierarchySummary loadHierarchySummary loadCardHierarchySummary loadHierarchySummary
查看工作区数量 workspaceSummary loadWorkspaceSummary loadWorkspaceSummary loadWorkspaceSummary
定位卡片 cardContext,projectCardPath loadCardContext loadCardContext loadCardContext
查看执行限制 cardExecutionContext loadCardExecutionContext loadCardExecutionContext loadCardExecutionContext
刷新卡片详情 cardEntities,cardExecutionContexts loadCardEntities loadCardEntities loadCardEntities
查看子树统计 cardHierarchyStatistics loadHierarchyStatistics loadCardHierarchyStatistics loadHierarchyStatistics hierarchyStatistics
看板统计 kanbanStatistics loadKanbanStatistics loadBoardStatistics loadKanbanStatistics kanbanStatistics
创建卡片 createCards,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace createCards
编辑卡片 patchCard patchTaskCard patchCard patchTaskCard
移动和排序 reorderCards reorderTaskCards saveCardPositions reorderTaskCards reorderCards
批量修改 mutateCards,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace createProjectWithInbox
删除卡片 patchCard,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace patchCard
恢复卡片 restoreCard restoreTaskCard restoreEntity restoreTaskCard restoreCard
永久删除卡片 deleteCard,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace permanentlyDeleteCard
删除影响预览 deletionImpact loadDeletionImpact loadPermanentDeletionImpact loadDeletionImpact
浏览归档和回收站 dataManagementPage loadDataManagementPage loadDataManagementPage loadDataManagementPage
日历 listCalendarCards loadCalendarCards loadCalendarCards loadCalendarCards
日程 listScheduleCards loadScheduleCards loadScheduleCards loadScheduleCards
逾期 listOverdueCards loadOverdueCards loadOverdueCards loadOverdueCards
重要 listImportantCards loadImportantCards loadImportantCards loadImportantCards
今日推荐 listNowCards loadNowCards loadNowCards nowCards listNowCards
轮换与跳过推荐 listNowCards loadNowCards loadNowCards nowCards listNowCards
标签筛选 listTagCards,countTagCards loadTagCards loadTagCards loadTagCards
状态筛选 listProjectStatusCards loadProjectStatusCards loadProjectStatusCards loadProjectStatusCards
工作区搜索 searchWorkspace searchWorkspace search searchWorkspace
标签列表 listTags,workspaceCatalog loadWorkspaceCatalog @startup loadWorkspaceCatalog listTags
新建标签 createTag createTag createTag createTag
编辑标签 patchTag patchTag patchTag patchTag
移动标签视图卡片 planTagMove planTagMove planTagMove planTagMove planTagMove
删除与恢复标签 patchTag manageDeleted restoreEntity patchTag patchTag
永久删除标签 deleteTag,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace permanentlyDeleteTag
重复补算 listDueRecurrence,expandRecurrence expandDueRecurrenceRules @main expandRecurrenceRule listDueRecurrence,expandRecurrence
提前完成未来实例 mutateWorkspace,patchCard mutateWorkspace applyCardMutationBatch mutateWorkspace patchCard
提醒时间规划 planReminders planReminders @scheduler planReminders planReminders
读取提醒 getCardReminders reminderSpecs loadCardReminderSettings reminderSpecs
保存提醒 saveCardReminders reminderSpecs saveCardReminderSettings setReminderSpecs saveCardReminderSettings
提醒延后与回执 delayReminder delayReminder delayReminder delayReminder delayReminder
任务统计 taskStatistics loadTaskStatistics loadTaskStatistics loadTaskStatistics taskStatistics
推进统计 focusStatistics loadFocusStatistics loadFocusStatistics loadFocusStatistics projectFocusTotals
分配推进 assignFocus assignFocus assignGlobalFocusRecord assignFocus assignFocus
推进记账 recordFocus,completeFocus recordFocusCredit recordFocusCredit recordFocusCredit completeFocus
保存计时状态 saveFocusState saveFocusState @main saveFocusState saveFocusState
结束计时 completeFocus completeFocusSession @main completeFocusSession completeFocus
查看习惯 listHabits loadHabitPage loadHabitPage loadHabitPage
习惯统计 habitStatistics loadHabitStatistics loadHabitStatistics habitStatistics habitStatistics
创建习惯 createHabit createHabit createHabit createHabit createHabit
修改习惯 updateHabit updateHabit updateHabit updateHabit updateHabit
停用与删除习惯 setHabitLifecycle setHabitLifecycle deleteHabit setHabitLifecycle setHabitLifecycle
恢复习惯 restoreHabit manageDeleted restoreEntity manageHabit restoreHabit
永久删除习惯 deleteHabit,mutateWorkspace mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace permanentlyDeleteHabit
习惯打卡 setHabitCheckin setHabitCheckin setHabitCheckin setHabitCheckin setHabitCheckin
项目笔记检测 hasActiveProjectNotes hasActiveProjectNotes hasActiveProjectNotes hasActiveProjectNotes hasActiveProjectNotes
读取笔记 getNoteDocument loadNoteBlockDocument loadNoteDocument loadNoteDocument
保存笔记 saveNoteDocument saveNoteBlockDocument saveNoteBlockDocument saveNoteDocument saveNoteDocument
主页首次保存 saveNoteDocument saveNoteBlockDocument saveNoteBlockDocument saveNoteDocument
笔记任务绑定 saveNoteDocument saveNoteBlockDocument saveNoteBlockDocument saveNoteDocument saveNoteDocument
笔记任务分组 noteTaskGroups loadNoteTaskGroups loadNoteTaskGroups loadNoteTaskGroups noteTaskGroups
笔记元数据 noteSnapshots,mutateWorkspace,patchCard mutateWorkspace updateNoteMetadata mutateWorkspace patchCard
查看笔记历史 noteHistory noteHistory loadNoteVersions noteHistory noteHistory
恢复笔记版本 saveNoteDocument saveNoteBlockDocument restoreNoteVersion saveNoteDocument saveNoteDocument
搜索引用目标 searchReferenceTargets searchReferenceTargets searchNoteReferenceTargets searchReferenceTargets
查看反向链接 listBacklinks loadBacklinks loadEntityBacklinks loadBacklinks backlinks
读取卡片引用 listCardReferences loadCardReferences loadCardReferences loadCardReferences
跳转引用 resolveReference resolveReference resolveReferenceTarget resolveReference
增删卡片引用 setCardReference setCardReference removeCardReference setCardReference setCardReference
共享偏好 loadAppState,patchAppState patchAppState patchAppSetting patchAppState loadAppState,patchAppState
查看同步冲突 syncConflicts loadSyncConflicts loadSyncConflicts loadSyncConflicts
处理同步冲突 resolveSyncConflict resolveSyncConflict resolveSyncConflict resolveSyncConflict resolveSyncConflict
同步状态 syncStatus,syncRuntimeStatus loadSyncStatus loadSyncStatus loadSyncStatus
初始化同步 syncIdentity,seedSyncBaseline createSyncStore @sync seedSyncBaseline syncIdentity,seedSyncBaseline
同步检查点 syncCheckpointPage checkpointPage @sync checkpointPage checkpointPage
发送本地更改 claimSyncOperations,syncOutbox,ackSyncOutbox,deferSyncOutbox createSyncStore @sync claimSyncOperations pendingSyncOperations,acknowledgeSyncOperation
接收远端更改 syncCursor,stageSyncInbox,applyCoreSyncInbox createSyncStore @sync applyStagedCoreSync syncCursor,stageRemoteSyncBatch,applyStagedCoreSync
校验附件 validateSyncImage validateSyncImage @sync validateSyncImage validateSyncImage
恢复附件 - recoverBootstrapImages @bootstrap bootstrapImageNames bootstrapImageNames
工作区初始化与迁移 - - @provision
隐私空间 privacyAccess privacyAccess @main privacyAccess privacyAccess
系统收件箱 listRootCards loadBoardCardPage loadBoardCardPage listRootCards listRootCards
项目收件箱 mutateWorkspace,patchKanban mutateWorkspace applyWorkspaceMutationBatch mutateWorkspace createProjectWithInbox,patchKanban
`.trim().split('\n').map(line=>line.split(' '))
assert.equal(cases.length,92,'Review the use-case denominator')
assert.equal(new Set(cases.map(row=>row[0])).size,cases.length)
const local = ['Mac 全局快捷收件','Mac Pro 购买与恢复','Mac 工作区备份导入导出','iOS 离线工作区引导']
const infra = ['health','listEvents','eventCursor','exchangeSyncV2']
const used = new Set(infra)
// These four rows are reviewed exclusions from the numerator only.
const gaps = new Map([

])
const specialEntries = new Set(['@main','@sync','@scheduler','@bootstrap','@startup'])
assert.doesNotMatch(read('src/main/storage/reader.ts'), /function (hasActiveProjectNotes|loadNoteTaskGroups|wouldExceedProjectLimit)\(/)
assert.doesNotMatch(read('src/main/storage/reminders.ts'), /function (snoozeReminder|delayReminder)\(/)
assert.doesNotMatch(ios, /anchor\.addingTimeInterval\(-Double\(spec\.offsetMinutes/)
assert(ios.includes('client.createProjectWithInbox(') && !ios.includes('client.createProject('))
assert(read(sources+'YishanKanbanIOSFeatures/YishanKanbanWorkspaceView.swift').includes('model.maintainRecurrenceWhileActive('))
assert(read('src/main/storage/databaseManager.ts').includes("'--catalog'"))
assert(read('kernel/internal/workspace/workspace_batch.go').includes('scoped.purgeInactiveTarget('))
let passed = 0
const rows = cases.map(([name,ids,method,entry,client,workflow],i)=>{
  const operations = ids==='-'?[]:ids.split(',').map(id=>{
    used.add(id)
    const op=ops.find(o=>o.id===id)
    assert(op,id)
    return op
  })
  const methods = new Set()
  const iosCalls = new Set()
  for (const op of operations) {
    const block = dispatch.split(/\n\tcase /).find(b=>b.split(':')[0].includes('"'+op.mobile+'"'))
    for (const match of (block || '').matchAll(/(?:repo|workspace)\.(\w+)\(/g)) methods.add(match[1])
    for (const fn of swift.split('public func ').slice(1)) {
      const call=fn.split('(')[0]
      if (fn.includes('operation: .'+op.id+',') && ios.includes('client.'+call+'(')) iosCalls.add(call)
    }
  }
  if(entry==='@bootstrap'){
    assert(runtime.includes("'--inspect-bootstrap'") && read('kernel/cmd/yishankanban-kernel/main.go').includes('workspace.InspectBootstrapImages('))
    assert(ios.includes('client.bootstrapImageNames(') && swift.includes('MobilebridgeBootstrapImageNames('))
    assert(read('kernel/mobilebridge/service.go').includes('workspace.InspectBootstrapImages('))
    methods.add('InspectBootstrapImages')
    iosCalls.add('bootstrapImageNames')
  }
  const macCall = (entry==='@scheduler' && read('src/main/system/reminderScheduler.ts').includes('planner.'+method+'(')) || mac.includes('kernelWriter.'+method+'(') || mac.includes('writer.'+method+'(')
    || sync.includes('.'+method+'(') || sync.includes('.'+method+'.bind(')
  const id='B'+String(i+1).padStart(3,'0')
  if(id==='B090'){
    assert(ios.includes('client.privacyAccess(') && read('kernel/internal/workspace/snapshot.go').includes('r.scopeSnapshot(tx)'))
    assert(read('kernel/internal/workspace/policy_generated.go').includes('project_privacy_access'))
  }
  if(id==='B084'){
    assert(ios.includes('client.exportCheckpoint(') && ios.includes('objects.manifest') && sync.includes('objects.manifest'))
  }
  if(id==='B069'){
    assert(runtime.includes('reconcileTodos: !restoreVersionId') && swift.includes('reconcileTodos: editorBase != nil'))
    assert(ios.includes('editorBase: editorSave ? document.document') && read(sources+'YishanKanbanIOSFeatures/YishanKanbanWorkspaceView.swift').includes('payload: draft, editorSave: true'))
  }
  if(entry==='@provision'){
    const manager=read('src/main/storage/databaseManager.ts')
    const cli=read('kernel/cmd/yishankanban-kernel/main.go')
    assert(manager.includes('await createKernelWorkspace(space)') && manager.includes("'--upgrade-local'"))
    assert(cli.includes('workspace.CreateLocalWorkspace(') && cli.includes('workspace.OpenReadWrite(*workspacePath)'))
    assert(read('native/ios/YishanKanbanIOS/YishanKanbanIOSApp.swift').includes('MobilebridgeCreateLocalWorkspace('))
    assert(read('kernel/mobilebridge/create.go').includes('workspace.CreateLocalWorkspace('))
    assert(read('kernel/mobilebridge/service.go').includes('workspace.OpenReadWrite(path)'))
    methods.add('CreateLocalWorkspace')
    methods.add('OpenReadWrite')
    iosCalls.add('createLocalWorkspace / Open')
    passed++
  } else if(workflow){
    assert(macCall,id+' Mac runtime')
    assert(specialEntries.has(entry) || ui.includes('workspaceRepository.'+entry+'('),id+' Mac UI')
    assert(entry==='@bootstrap'||runtime.includes('client.'+client+'('),id+' HTTP')
    for(const fn of workflow.split(',')) assert(iosCalls.has(fn),id+' Swift '+fn)
    assert(methods.size,id+' Go')
    assert(results.includes('verified '+id+'\n'),id+' missing executed comparison')
  } else if(entry){
    assert(macCall && ui.includes('workspaceRepository.'+entry+'('),name+' Mac')
    assert(runtime.includes('client.'+client+'('),name+' HTTP')
    assert(iosCalls.size && methods.size,name+' Swift / Go')
    const primary = ids.split(',')[0]
    assert(fixture.includes('{"'+primary+'",'),name+' fixture')
    const op = operations[0]
    if (fixture.includes('{"'+primary+'", "'+op.method+'",')) {
      assert(fixture.split('{"'+primary+'", "'+op.method+'",')[1].split('\n')[0].includes('"'+op.mobile+'"'),name+' bridge')
    }
    passed++
  }
  assert.equal(!entry,gaps.has(id),id+' review changed coverage')
  if(workflow) passed++
  return [id,name,ids,entry|| (macCall?method:'—'),workflow?.replaceAll(',', ', ') || [...iosCalls].join(', ')||'—',[...methods].join(', ')||'—',entry?'对照通过':gaps.get(id)].join(' | ')
})
assert.deepEqual(ops.filter(op=>!used.has(op.id)),[])
assert.equal(cases.length,92,'Review changes to M8 v1 denominator')
const target = cases.length
assert(passed>=target,'M8 requires at least '+target+' verified rows')
const ratio=n=>passed+'/'+n+'（'+(100*passed/n).toFixed(2)+'%）'
const doc=`# M8 业务共用审计 v1

冻结的 ${cases.length} 项双端业务中，${ratio(cases.length)} 通过正式入口检查及代表场景对照。100% 门槛为 ${target} 项。计入四个单端流程后为 ${ratio(cases.length+local.length)}。这两个比例均不代表源码行数或真机全流程通过率。

从最初 32 项起，另 60 项已逐项核对。新增 ${passed-32} 项对照通过，分母保持不变。单端流程包括 ${local.join('、')}。

运行 npm run audit:kernel-business 重建，npm run check:kernel-business 复核。核对 ${ops.length} 个 HTTP 操作，其中健康检查、两项事件传输和 V2 对象传输不计为业务。Mac 栏列出渲染层仓库方法或主进程入口。@startup 表示启动，@main 表示主进程直接调度，@scheduler 表示提醒调度，@sync 表示同步，@bootstrap 表示独立引导检查。@provision 表示建库及 V2–V4 升级，见 [TestProvisionParity](../../kernel/mobilebridge/provision_test.go)。Go 栏列出相关操作映射，可能包含仅用于某一端的包装方法。

原有对照见 [business_parity_test.go](../../kernel/mobilebridge/business_parity_test.go)。新增 [TestWorkflowParity](../../kernel/mobilebridge/workflow_parity_test.go) 在两个临时库上分别执行桌面 HTTP 和移动桥接请求，按 B 编号核对响应或落库结果。引导附件清单通过独立只读入口核对。每项必须实际执行两侧断言。比较时归一化生成的 ID 和部分时间字段。审计静态追踪 TS 和 Swift 调用，不执行完整界面或真实 S3。多动作条目仅计代表场景，具体边界见路线文档。

旧路径与例外见 [迁移路线](shared-kernel-roadmap.md)。新用例、拆分或删除需评审分母。

ID | 结果 | 契约 ID | Mac | iOS | Go | 证据
--- | --- | --- | --- | --- | --- | ---
${rows.join('\n')}
`
const file='docs/architecture/kernel-business-audit.md'
if(process.argv.includes('--check'))assert(read(file)===doc,'Run npm run audit:kernel-business')
else writeFileSync(file,doc)
console.log(doc.split('\n')[2])
