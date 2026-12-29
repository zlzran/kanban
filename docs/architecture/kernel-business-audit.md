# M8 业务共用审计 v1

冻结的 92 项双端业务中，92/92（100.00%） 通过正式入口检查及代表场景对照。100% 门槛为 92 项。计入四个单端流程后为 92/96（95.83%）。这两个比例均不代表源码行数或真机全流程通过率。

从最初 32 项起，另 60 项已逐项核对。新增 60 项对照通过，分母保持不变。单端流程包括 Mac 全局快捷收件、Mac Pro 购买与恢复、Mac 工作区备份导入导出、iOS 离线工作区引导。

运行 npm run audit:kernel-business 重建，npm run check:kernel-business 复核。核对 96 个 HTTP 操作，其中健康检查、两项事件传输和 V2 对象传输不计为业务。Mac 栏列出渲染层仓库方法或主进程入口。@startup 表示启动，@main 表示主进程直接调度，@scheduler 表示提醒调度，@sync 表示同步，@bootstrap 表示独立引导检查。@provision 表示建库及 V2–V4 升级，见 [TestProvisionParity](../../kernel/mobilebridge/provision_test.go)。Go 栏列出相关操作映射，可能包含仅用于某一端的包装方法。

原有对照见 [business_parity_test.go](../../kernel/mobilebridge/business_parity_test.go)。新增 [TestWorkflowParity](../../kernel/mobilebridge/workflow_parity_test.go) 在两个临时库上分别执行桌面 HTTP 和移动桥接请求，按 B 编号核对响应或落库结果。引导附件清单通过独立只读入口核对。每项必须实际执行两侧断言。比较时归一化生成的 ID 和部分时间字段。审计静态追踪 TS 和 Swift 调用，不执行完整界面或真实 S3。多动作条目仅计代表场景，具体边界见路线文档。

旧路径与例外见 [迁移路线](shared-kernel-roadmap.md)。新用例、拆分或删除需评审分母。

ID | 结果 | 契约 ID | Mac | iOS | Go | 证据
--- | --- | --- | --- | --- | --- | ---
B001 | 浏览项目 | listProjects,workspaceCatalog | @startup | listProjects | ListProjects, WorkspaceCatalog | 对照通过
B002 | 新建项目 | createProject,mutateWorkspace | applyWorkspaceMutationBatch | createProjectWithInbox | CreateProject, MutateWorkspace | 对照通过
B003 | 编辑项目 | patchProject | patchProject | patchProject | PatchProject | 对照通过
B004 | 归档及恢复项目 | patchProject | saveProjectLifecycle | patchProject | PatchProject | 对照通过
B005 | 永久删除项目 | deleteProject,mutateWorkspace | applyWorkspaceMutationBatch | permanentlyDeleteProject | PermanentlyDeleteProject, MutateWorkspace | 对照通过
B006 | 项目数量限制 | mutateWorkspace,patchProject | applyWorkspaceMutationBatch | createProjectWithInbox, patchProject | MutateWorkspace, PatchProject | 对照通过
B007 | 浏览看板 | listKanbans | loadProjectBoardShells | listKanbans | ListKanbanShells | 对照通过
B008 | 新建看板 | createKanban | createBoard | createKanban | CreateKanban | 对照通过
B009 | 编辑看板 | patchKanban | patchBoard | patchKanban | PatchKanban | 对照通过
B010 | 归档及恢复看板 | patchKanban | restoreEntity | patchKanban | PatchKanban | 对照通过
B011 | 永久删除看板 | deleteKanban,mutateWorkspace | applyWorkspaceMutationBatch | permanentlyDeleteKanban | PermanentlyDeleteKanban, MutateWorkspace | 对照通过
B012 | 浏览根卡片 | listRootCards | loadBoardCardPage | listRootCards | ListRootCards | 对照通过
B013 | 浏览子卡片 | listChildCards | loadCardChildren | listChildCards | ListChildCards | 对照通过
B014 | 检查子树完成情况 | cardHierarchySummary | loadCardHierarchySummary | hierarchySummary | LoadHierarchySummary | 对照通过
B015 | 查看工作区数量 | workspaceSummary | loadWorkspaceSummary | workspaceSummary | LoadWorkspaceSummary | 对照通过
B016 | 定位卡片 | cardContext,projectCardPath | loadCardContext | cardContext, projectCardPath | LoadCardContext, LoadProjectCardPath | 对照通过
B017 | 查看执行限制 | cardExecutionContext | loadCardExecutionContext | cardExecutionContext | LoadCardExecutionContext | 对照通过
B018 | 刷新卡片详情 | cardEntities,cardExecutionContexts | loadCardEntities | cardEntities, cardExecutionContexts | LoadCardEntities, LoadCardExecutionContexts | 对照通过
B019 | 查看子树统计 | cardHierarchyStatistics | loadCardHierarchyStatistics | hierarchyStatistics | LoadHierarchyStatistics | 对照通过
B020 | 看板统计 | kanbanStatistics | loadBoardStatistics | kanbanStatistics | LoadKanbanStatistics | 对照通过
B021 | 创建卡片 | createCards,mutateWorkspace | applyWorkspaceMutationBatch | createCards | CreateTaskCards, MutateWorkspace | 对照通过
B022 | 编辑卡片 | patchCard | patchCard | patchCard | PatchTaskCard | 对照通过
B023 | 移动和排序 | reorderCards | saveCardPositions | reorderCards | ReorderTaskCards | 对照通过
B024 | 批量修改 | mutateCards,mutateWorkspace | applyWorkspaceMutationBatch | createProjectWithInbox | MutateTaskCards, MutateWorkspace | 对照通过
B025 | 删除卡片 | patchCard,mutateWorkspace | applyWorkspaceMutationBatch | patchCard | PatchTaskCard, MutateWorkspace | 对照通过
B026 | 恢复卡片 | restoreCard | restoreEntity | restoreCard | RestoreTaskCard | 对照通过
B027 | 永久删除卡片 | deleteCard,mutateWorkspace | applyWorkspaceMutationBatch | permanentlyDeleteCard | PermanentlyDeleteTaskCard, MutateWorkspace | 对照通过
B028 | 删除影响预览 | deletionImpact | loadPermanentDeletionImpact | deletionImpact | LoadDeletionImpact | 对照通过
B029 | 浏览归档和回收站 | dataManagementPage | loadDataManagementPage | dataManagementPage | LoadDataManagementPage | 对照通过
B030 | 日历 | listCalendarCards | loadCalendarCards | listCalendarCards | LoadCalendarCards | 对照通过
B031 | 日程 | listScheduleCards | loadScheduleCards | listScheduleCards | LoadScheduleCards | 对照通过
B032 | 逾期 | listOverdueCards | loadOverdueCards | listOverdueCards | LoadOverdueCards | 对照通过
B033 | 重要 | listImportantCards | loadImportantCards | listImportantCards | LoadImportantCards | 对照通过
B034 | 今日推荐 | listNowCards | loadNowCards | listNowCards | LoadNowCards | 对照通过
B035 | 轮换与跳过推荐 | listNowCards | loadNowCards | listNowCards | LoadNowCards | 对照通过
B036 | 标签筛选 | listTagCards,countTagCards | loadTagCards | listTagCards, countTagCards | LoadTagCards, CountTagCards | 对照通过
B037 | 状态筛选 | listProjectStatusCards | loadProjectStatusCards | listProjectStatusCards | LoadProjectStatusCards | 对照通过
B038 | 工作区搜索 | searchWorkspace | search | searchWorkspace | SearchWorkspace | 对照通过
B039 | 标签列表 | listTags,workspaceCatalog | @startup | listTags | ListTags, WorkspaceCatalog | 对照通过
B040 | 新建标签 | createTag | createTag | createTag | CreateTag | 对照通过
B041 | 编辑标签 | patchTag | patchTag | patchTag | PatchTag | 对照通过
B042 | 移动标签视图卡片 | planTagMove | planTagMove | planTagMove | PlanTagMove | 对照通过
B043 | 删除与恢复标签 | patchTag | restoreEntity | patchTag | PatchTag | 对照通过
B044 | 永久删除标签 | deleteTag,mutateWorkspace | applyWorkspaceMutationBatch | permanentlyDeleteTag | PermanentlyDeleteTag, MutateWorkspace | 对照通过
B045 | 重复补算 | listDueRecurrence,expandRecurrence | @main | listDueRecurrence, expandRecurrence | ListDueRecurrenceRules, ExpandRecurrenceRule | 对照通过
B046 | 提前完成未来实例 | mutateWorkspace,patchCard | applyCardMutationBatch | patchCard | MutateWorkspace, PatchTaskCard | 对照通过
B047 | 提醒时间规划 | planReminders | @scheduler | planReminders | PlanCardReminders, PlanReminders | 对照通过
B048 | 读取提醒 | getCardReminders | loadCardReminderSettings | cardReminderSettings | LoadCardReminderSettings | 对照通过
B049 | 保存提醒 | saveCardReminders | saveCardReminderSettings | saveCardReminderSettings | SaveReminderCommand | 对照通过
B050 | 提醒延后与回执 | delayReminder | delayReminder | delayReminder | DelayReminder | 对照通过
B051 | 任务统计 | taskStatistics | loadTaskStatistics | taskStatistics | LoadTaskStatistics | 对照通过
B052 | 推进统计 | focusStatistics | loadFocusStatistics | projectFocusTotals | LoadFocusStatistics | 对照通过
B053 | 分配推进 | assignFocus | assignGlobalFocusRecord | assignFocus | AssignFocus | 对照通过
B054 | 推进记账 | recordFocus,completeFocus | recordFocusCredit | completeFocus | RecordFocusCredit, CompleteFocusSession | 对照通过
B055 | 保存计时状态 | saveFocusState | @main | saveFocusState | SaveFocusState | 对照通过
B056 | 结束计时 | completeFocus | @main | completeFocus | CompleteFocusSession | 对照通过
B057 | 查看习惯 | listHabits | loadHabitPage | listHabits | ScopedHabitPage | 对照通过
B058 | 习惯统计 | habitStatistics | loadHabitStatistics | habitStatistics | HabitStatistics | 对照通过
B059 | 创建习惯 | createHabit | createHabit | createHabit | CreateHabit | 对照通过
B060 | 修改习惯 | updateHabit | updateHabit | updateHabit | UpdateHabit | 对照通过
B061 | 停用与删除习惯 | setHabitLifecycle | deleteHabit | setHabitLifecycle | SetHabitLifecycle | 对照通过
B062 | 恢复习惯 | restoreHabit | restoreEntity | restoreHabit | RestoreHabit, PermanentlyDeleteHabit | 对照通过
B063 | 永久删除习惯 | deleteHabit,mutateWorkspace | applyWorkspaceMutationBatch | permanentlyDeleteHabit | RestoreHabit, PermanentlyDeleteHabit, MutateWorkspace | 对照通过
B064 | 习惯打卡 | setHabitCheckin | setHabitCheckin | setHabitCheckin | SetHabitCheckinChecked | 对照通过
B065 | 项目笔记检测 | hasActiveProjectNotes | hasActiveProjectNotes | hasActiveProjectNotes | HasActiveProjectNotes | 对照通过
B066 | 读取笔记 | getNoteDocument | loadNoteDocument | loadNoteDocument | LoadNoteDocument | 对照通过
B067 | 保存笔记 | saveNoteDocument | saveNoteBlockDocument | saveNoteDocument | SaveNoteDocument | 对照通过
B068 | 主页首次保存 | saveNoteDocument | saveNoteBlockDocument | saveNoteDocument | SaveNoteDocument | 对照通过
B069 | 笔记任务绑定 | saveNoteDocument | saveNoteBlockDocument | saveNoteDocument | SaveNoteDocument | 对照通过
B070 | 笔记任务分组 | noteTaskGroups | loadNoteTaskGroups | noteTaskGroups | NoteTaskGroups | 对照通过
B071 | 笔记元数据 | noteSnapshots,mutateWorkspace,patchCard | updateNoteMetadata | patchCard | NoteSearchFields, NoteSnapshots, MutateWorkspace, PatchTaskCard | 对照通过
B072 | 查看笔记历史 | noteHistory | loadNoteVersions | noteHistory | NoteHistory | 对照通过
B073 | 恢复笔记版本 | saveNoteDocument | restoreNoteVersion | saveNoteDocument | SaveNoteDocument | 对照通过
B074 | 搜索引用目标 | searchReferenceTargets | searchNoteReferenceTargets | searchReferenceTargets | SearchReferenceTargets | 对照通过
B075 | 查看反向链接 | listBacklinks | loadEntityBacklinks | backlinks | LoadBacklinks | 对照通过
B076 | 读取卡片引用 | listCardReferences | loadCardReferences | cardReferences | LoadCardReferences | 对照通过
B077 | 跳转引用 | resolveReference | resolveReferenceTarget | resolveReference | ResolveReferenceTarget | 对照通过
B078 | 增删卡片引用 | setCardReference | removeCardReference | setCardReference | SetCardReferenceCommand | 对照通过
B079 | 共享偏好 | loadAppState,patchAppState | patchAppSetting | loadAppState, patchAppState | LoadAppState, PatchAppStateChecked | 对照通过
B080 | 查看同步冲突 | syncConflicts | loadSyncConflicts | syncConflicts | LoadSyncConflicts | 对照通过
B081 | 处理同步冲突 | resolveSyncConflict | resolveSyncConflict | resolveSyncConflict | ResolveSyncConflict | 对照通过
B082 | 同步状态 | syncStatus,syncRuntimeStatus | loadSyncStatus | syncStatus, recordSyncRuntimeStatus | LoadSyncStatus, RecordSyncRuntimeStatus | 对照通过
B083 | 初始化同步 | syncIdentity,seedSyncBaseline | @sync | syncIdentity, seedSyncBaseline | SyncIdentity, SeedSyncBaseline | 对照通过
B084 | 同步检查点 | syncCheckpointPage | @sync | checkpointPage | CheckpointPage | 对照通过
B085 | 发送本地更改 | claimSyncOperations,syncOutbox,ackSyncOutbox,deferSyncOutbox | @sync | pendingSyncOperations, acknowledgeSyncOperation | ClaimSyncOperations, PendingSyncOperations, AcknowledgeSyncOperation, DeferSyncOperation | 对照通过
B086 | 接收远端更改 | syncCursor,stageSyncInbox,applyCoreSyncInbox | @sync | syncCursor, stageRemoteSyncBatch, applyStagedCoreSync | SyncCursor, StageRemoteSyncBatch, ApplyStagedCoreSync | 对照通过
B087 | 校验附件 | validateSyncImage | @sync | validateSyncImage | ValidSyncImage | 对照通过
B088 | 恢复附件 | - | @bootstrap | bootstrapImageNames | InspectBootstrapImages | 对照通过
B089 | 工作区初始化与迁移 | - | @provision | createLocalWorkspace / Open | CreateLocalWorkspace, OpenReadWrite | 对照通过
B090 | 隐私空间 | privacyAccess | @main | privacyAccess | PrivacyAccess | 对照通过
B091 | 系统收件箱 | listRootCards | loadBoardCardPage | listRootCards | ListRootCards | 对照通过
B092 | 项目收件箱 | mutateWorkspace,patchKanban | applyWorkspaceMutationBatch | createProjectWithInbox, patchKanban | MutateWorkspace, PatchKanban | 对照通过
