# Cardex/Vistask 代码拆分重构 - 任务清单

关联 spec：`.trae/specs/code-refactor-2026-09-03/spec.md`
仓库根目录：/Users/ranshaoqiang/Documents/ChatGPT/Cardex

***

## 总体依赖图

```
T01 shared (types/constants/utils/normalizers) ─┐
  ├─ T02 main/storage/* 拆分                    ├─ T09 最终 build 验证
  ├─ T03 main/windows+system+ipc 拆分           │
  └─ T04..T11 renderer (hooks/operations/UI)  ──┘
         └─ T12 styles 拆分（并行）
```

***

## Task 1: 建立 `src/shared/` 共享层（类型、常量、工具、规范化器）

**Status: pending**
**Priority: high**
**Dependencies: none**
**Covers AC: AC-rule-1, AC-rule-2, AC-rubric-3**

### 范围

1.1 创建目录：`src/shared/types/`、`src/shared/constants/`、`src/shared/utils/`、`src/shared/normalizers/`
1.2 types/*：按领域拆分 index.d.ts 中全部类型（card、board、project、tag、theme、shortcut、display、app、search），附带 index.ts 统一 export
1.3 constants/*：把 App.tsx、storage.ts 中重复的常量移到此处一份
\- filterOptions.ts: STATUS\_LABELS / EDITABLE\_STATUSES / CARD\_FILTER\_OPTIONS / DEFAULT\_FILTER / INBOX\_FILTER
\- defaults.ts: DEFAULT\_THEME\_PALETTE / DEFAULT\_SHORTCUTS / FOCUS\_CREDIT\_THRESHOLD / COLORS
\- specialIds.ts: INBOX\_BOARD\_ID / INBOX\_BOARD\_TITLE / LEGACY\_DEFAULT\_BOARDS
1.4 utils/*：
\- uid.ts:* *`export const uid = () => crypto.randomUUID()`
\- dragPreview\.ts: 合并 App.tsx（79 行完整版）与 BoardComponents.tsx（48 行简化版）为一个权威实现，注意两者在 container.appendChild 顺序与 pointerEvents、样式赋值上的差异，以 App.tsx 为准（因为 BoardComponents 版缺少了* *`drag-preview`* *class 赋值）
\- formatters.ts: formatDuration, formatDue, calculateFocusCredit, createDockIconDataUrl
\- datetime.ts: dateTimeInputValue, formatScheduleDateTime, repeatOccurrence, repeatOccurrences（从 App.tsx 中移出）
1.5 normalizers/*：
\- theme.ts: normalizeThemePalette, normalizeThemeSettings（以 App.tsx 版本为准，因为它更完整地处理了 `activeThemeId` 兼容）
\- shortcut.ts: normalizeShortcuts（合并 storage.ts 与 App.tsx 两处）
\- state.ts: normalizeStoredState + normalizeBoardCards + emptyState + isBoardState + uid（App.tsx 中那套）
1.6 消除重复：删除 App.tsx 和 storage.ts 以及 BoardComponents.tsx 中被共享层替换的重复定义，改为 import
1.7 `preload/index.d.ts` 调整：具体类型不再重复书写，改为使用 `import(...)` 类型或保留对 shared/types 的镜像引用（若全局声明仍需要）；**必须保证 Window\.api 的整体形状在全局仍可解析**

### Test Requirements

- **TR-rule-1.1**: `grep -rn "function setScaledDragPreview\|const setScaledDragPreview" --include="*.ts" --include="*.tsx" src/ | wc -l` 输出为 `1`

- **TR-rule-1.2**: `grep -rn "normalizeThemePalette\|normalizeThemeSettings\|DEFAULT_SHORTCUTS\|DEFAULT_THEME_PALETTE" --include="*.ts" --include="*.tsx" src/` 中定义行（函数/const 赋值）各自出现 1 次

- **TR-rule-1.3**: `npm run typecheck` 退出码 0，0 个 TS 错误

- **TR-rule-1.4**: `src/shared/types/index.ts` 中导出的类型名集合必须包含 preload/index.d.ts 中定义的所有接口名（BoardCard、Project、Board、BoardState 等），可通过交叉比对验证

- **TR-rubric-1.5 - shared 覆盖率（scale 0-2，阈值 2）**

  - 2: 9 类类型文件 + 3 个 constants 文件 + 4 个 utils 文件 + 3 个 normalizers 文件均创建完毕并实际被至少一个 main 或 renderer 文件 import

  - 1: 大部分完成，有 1-2 个 utils 或 normalizers 未迁移

  - 0: shared 目录为空或未建立

***

## Task 2: 拆分 `src/main/storage.ts` → `src/main/storage/*`

**Status: pending**
**Priority: high**
**Dependencies: T1**
**Covers AC: AC-rule-5, AC-rule-7, AC-rule-8, AC-rubric-2**

### 范围

2.1 创建目录 `src/main/storage/`
2.2 types.ts：StoredCard / StoredProject / StoredTag / StoredBoard / StoredFocus / StoredThemePalette / StoredThemeSettings / StoredShortcutSettings / StoredState + BoardRow / ProjectRow / TagRow / CardRow
2.3 connection.ts：database / databasePath / defaultDatabasePath / settingsPath 变量 + parseStoredNumberArray + openDatabase + openExistingVistaskDatabase + currentDatabase
2.4 schema.ts：ensureSchema（含所有 CREATE TABLE + ALTER TABLE 迁移 + 兜底默认项目插入）
2.5 normalizers.ts：normalizeState + normalizeShortcuts + normalizeThemePalette + normalizeThemeSettings（优先引用 shared/normalizers 对应函数，必要时做 Stored\* 适配层）
2.6 writer.ts：saveStateTo（含整个 BEGIN/COMMIT 事务、所有 upsert/delete 语句）
2.7 reader.ts：loadBoardState（所有 SELECT 查询 + 逐字段组装）
2.8 databaseManager.ts：initializeStorage / closeStorage / addQuickInboxCard / createDatabase / selectExistingDatabase / switchDatabase / getDatabaseInfo / saveBoardState / loadBoardState（对外薄壳，调用 reader/writer/connection）
2.9 `src/main/storage.ts` 改为仅 `export * from './storage/...'` 的 re-export 薄壳，**必须保持与原文件一致的 9 个导出**

### Test Requirements

- **TR-rule-2.1**: `src/main/index.ts` 中 `import { ... } from './storage'` 保持不变，typecheck 通过

- **TR-rule-2.2**: `npm run typecheck` 0 错误；`node -e "const s = require('./out/main/storage'); console.log(Object.keys(s).length)"`（如已有 build）可解析到 ≥ 9 个具名导出

- **TR-rule-2.3**: `grep -n "CREATE TABLE IF NOT EXISTS metadata" src/main/storage/schema.ts` 存在且唯一（确保 schema 仅在一处）

- **TR-rule-2.4**: `wc -l src/main/storage.ts` ≤ 50 行

- **TR-rubric-2.5 - storage 拆分纯度（0-2，阈值 2）**

  - 2: 每个子文件都只做文件名对应的事情（schema 只有 SQL，writer 只有写入事务，reader 只有读取组装）；无跨职责代码

  - 1: 基本拆分正确，但 writer 或 reader 仍有 1-2 个不该在其中的小工具函数

  - 0: 仍存在 > 500 行 storage.ts

***

## Task 3: 拆分 `src/main/index.ts` → windows / system / ipc

**Status: pending**
**Priority: medium**
**Dependencies: T2**
**Covers AC: AC-rule-6, AC-rubric-2**

### 范围

3.1 创建 `src/main/windows/mainWindow.ts`：createWindow、showMainWindow、appIconPath（内部常量）
3.2 创建 `src/main/windows/quickInboxWindow.ts`：createQuickInboxWindow、openInbox、restoreAfterQuickInbox、quickInboxWindow/quickInboxOrigin 模块级变量
3.3 创建 `src/main/system/tray.ts`：createStatusBarIcon、updateStatusBar、syncStatusBarFocus、statusBarTray/statusBarFocus/statusBarTimer 变量
3.4 创建 `src/main/system/dock.ts`：setDockFocusMenu、performDockFocusAction
3.5 创建 `src/main/system/shortcuts.ts`：registerInboxShortcut、currentInboxShortcut 变量
3.6 创建 `src/main/ipc/handlers.ts`：所有 ipcMain.handle 的 handler 函数从匿名变为具名（handleGetSystemInfo、handleSetDockIcon、handleSetStatusBar、handleShortcutCaptureStart、handleShortcutSetInbox、handleInboxQuickAdd、handleBoardsLoad、handleBoardsSave、handleDatabaseCreate 等）
3.7 创建 `src/main/ipc/register.ts`：`registerIpcHandlers()` 集中调用所有 `ipcMain.handle(channel, handler)`
3.8 `src/main/index.ts` 精简为 app 生命周期骨架：app.setName、whenReady（调用 initializeStorage/registerIpcHandlers/createWindow/状态初始化）、before-quit、will-quit、window-all-closed、activate。模块级变量只保留 `appQuitting: boolean`

### Test Requirements

- **TR-rule-3.1**: `grep -c "ipcMain.handle" src/main/index.ts` = 0（所有 handle 注册迁到 ipc/register.ts）

- **TR-rule-3.2**: `grep -c "ipcMain.handle" src/main/ipc/register.ts` = main/index.ts 原有的 handle 数量（13 个，按实际统计验证）

- **TR-rule-3.3**: `npm run typecheck` 0 错误

- **TR-rule-3.4**: `wc -l src/main/index.ts` ≤ 180 行

- **TR-rubric-3.5 - main 拆分纯度（0-2，阈值 1）**

  - 2: windows/system/ipc 之间没有循环 import；每个子模块的导出都是文件名所暗示的职责

  - 1: 基本拆分正确，但有 1 个模块仍内联了不该有的变量

  - 0: main/index.ts 仍有 300+ 行或没有任何子模块

***

## Task 4: 拆出 useUndoRedo + useHoverTooltip Hooks

**Status: pending**
**Priority: high**
**Dependencies: T1**
**Covers AC: AC-rule-3, AC-rubric-1**

### 范围

4.1 `src/renderer/src/hooks/useUndoRedo.ts`
\- 入参：state / setState / setBoardDisplaySelections
\- 内部：undoStackRef / redoStackRef / historyModeRef / previousHistoryStateRef / historyNoticeTimerRef + showHistoryNotice / clearOperationHistory / undoLastOperation / redoLastOperation
\- 内部 useEffect：state 变化自动记录 undo（`previousHistoryStateRef` 对比那一段）
\- 导出：`{ undo, redo, clearHistory, historyNotice }`
4.2 `src/renderer/src/hooks/useHoverTooltip.ts`
\- 内部：hoverTooltip 状态、所有 listener（pointerover/pointerout/pointerdown/scroll/resize）的 useEffect + clearTooltip/beginTooltip/endTooltip
\- 导出：`{ tooltip, TooltipPortal }`（TooltipPortal 是渲染在 createPortal 里的悬浮 DOM 节点）
4.3 App.tsx 替换对应代码为调用 hooks

### Test Requirements

- **TR-rule-4.1**: `npm run typecheck` 0 错误

- **TR-rule-4.2**: App.tsx 中不再出现 `undoStackRef` / `hoverTooltipTargetRef` 字样

- **TR-rule-4.3**: `wc -l src/renderer/src/hooks/useUndoRedo.ts` ≤ 180；`wc -l src/renderer/src/hooks/useHoverTooltip.ts` ≤ 160

***

## Task 5: 拆出 useAutosave + useKeyboardShortcuts + useRepeatExpander + useBoardsViewport Hooks

**Status: pending**
**Priority: high**
**Dependencies: T4**
**Covers AC: AC-rule-3, AC-rubric-1**

### 范围

5.1 `hooks/useAutosave.ts`：saveTimerRef + 「state 变化 250ms debounce 保存」useEffect。入参：state, storageSwitching
5.2 `hooks/useKeyboardShortcuts.ts`：handleAppShortcut + keydown listener。入参：shortcuts / view / activeProjects / undo / redo / setView / setSearchOpen / setScheduleTab / setActiveProjectId / setState（或封装成 callback 集合，减少入参个数）
5.3 `hooks/useRepeatExpander.ts`：30s 定时器 + window\.focus 触发 expandRepeatCards。入参：setState，historyModeRef（可用参数或返回 setHistoryModeIgnored 让调用方处理）
5.4 `hooks/useBoardsViewport.ts`：viewport Ref + ResizeObserver/scroll/RAF + hasMoreRight/hasMoreBelow。导出 `{ viewportRef, hasMoreRight, hasMoreBelow, updateOverflow }`
5.5 App.tsx 全部替换

### Test Requirements

- **TR-rule-5.1**: `npm run typecheck` 0 错误

- **TR-rule-5.2**: App.tsx 中 `saveTimerRef` / `boardsViewportRef` / `handleAppShortcut` 关键词不再出现

- **TR-rule-5.3**: 四个 hooks 文件各自 ≤ 200 行

***

## Task 6: 拆出 useFocusTimer Hook

**Status: pending**
**Priority: high**
**Dependencies: T5**
**Covers AC: AC-rule-3, AC-rubric-1**

### 范围

6.1 `hooks/useFocusTimer.ts` 集中处理：
\- 1s tick（running 时 setNow）
\- focus 到期完成回调（endsAt ≤ now 时累加 focusMinutes/pomodoroCount 并清空 focus）
\- Dock icon 更新 → createDockIconDataUrl → window\.api.setDockIcon
\- Dock 状态 → window\.api.setDockFocusState
\- 状态栏 Tray → window\.api.setStatusBarFocus
\- Dock action callback → window\.api.onDockFocusAction
6.2 入参建议：`{ state, setState, now, setNow, dockTimerEnabled }` 或拆为 callback props，避免闭包过大
6.3 内部 formatDuration / calculateFocusCredit / createDockIconDataUrl 优先 import shared/utils 中已有的

### Test Requirements

- **TR-rule-6.1**: `npm run typecheck` 0 错误

- **TR-rule-6.2**: App.tsx 中不再出现 `createDockIconDataUrl` / `onDockFocusAction` / `setStatusBarFocus` 调用（这些应由 hook 内部发起）

- **TR-rule-6.3**: `wc -l src/renderer/src/hooks/useFocusTimer.ts` ≤ 260

***

## Task 7: 拆出 useBoardDerivedData Hook + operations 层

**Status: pending**
**Priority: high**
**Dependencies: T6**
**Covers AC: AC-rule-3, AC-rubric-1, AC-rubric-2**

### 范围

7.1 `hooks/useBoardDerivedData.ts`：所有 useMemo 派生数据集中处
\- 入参：state / selectedTagId / tagProjectIds / importantProjectIds / overdueProjectIds / tagCardStatus / includeCompleted / importantChildDisplay / overdueChildDisplay / overdueFlaggedOnly / activeProjectId / now / collapsed / childDisplaySelections / boardDisplaySelections / activeTagViewActive
\- 返回：{ activeProjects, activeTags, activeProjectIds, allCards, selectedTagIds, taggedCards, tagBoard, flaggedCards, displayedFlaggedCards, importantBoard, overdueCards, filteredOverdueCards, displayedOverdueCards, overdueBoard, scheduledCards, boardsById, startBlockersById, statistics, inboxBoard, displayedInboxBoard, inboxVisibleCount, regularVisibleBoards, activeProjectTagViews, activeTagViewConfig, visibleBoards, isTagViewActive, selectedProject, visibleProjectCardCount, shortcuts }
7.2 `operations/boardOperations.ts` / `cardOperations.ts` / `projectOperations.ts`
\- 采用「风格 A」：自定义 Hooks 接受 setState/dispatch 回调，内部直接操作
\- 至少覆盖：updateBoard / setBoardExecutionMode / setBoardHeight / setBoardHeightMode / addBoard / renameBoard / reorderBoards / setBoardStatus / updateCard / openNewCard / dropCard / addProject / renameProject / setProjectDeleted / archiveProject / reorderProjects
7.3 App.tsx 替换：原来的 setState 函数改为调用 operations hooks

### Test Requirements

- **TR-rule-7.1**: `npm run typecheck` 0 错误

- **TR-rule-7.2**: App.tsx 中原来的 20+ 个 setState 操作函数（addBoard / openNewCard / updateCard 等）定义不再出现（除 operations 封装外）

- **TR-rule-7.3**: `wc -l src/renderer/src/App.tsx` ≤ 900（初步瘦身，后续 UI 拆分后还会再降）

***

## Task 8: 拆分 BoardComponents.tsx → 多个 boards 子文件

**Status: pending**
**Priority: high**
**Dependencies: T7**
**Covers AC: AC-rule-8, AC-rubric-2, NFR5**

### 范围

8.1 `features/boards/TagProjectFilter.tsx`（已在 BoardComponents.tsx 中有完整实现，直接抽出）
8.2 `features/boards/BoardDisplayAction.tsx`（同理）
8.3 `features/boards/cardDisplayUtils.ts`：orderedChildCards / displayedChildCards + formatDue + resizeInlineTextarea
8.4 `features/boards/CardItem.tsx`：从 CardList 中抽出单条卡片渲染组件（拖拽、展开折叠、内联编辑、标注、过期标识、子卡片显示、inline textarea 自适应高度）。**props 必须完整提取，不得把 App.tsx 中所有 props 一股脑透传**
8.5 `features/boards/CardList.tsx`：CardList 组件本体（遍历调用 CardItem）
8.6 `features/boards/BoardColumn.tsx`：BoardColumn 组件本体
8.7 `BoardComponents.tsx` 改为仅 re-export（≤ 40 行）

### Test Requirements

- **TR-rule-8.1**: `npm run typecheck` 0 错误

- **TR-rule-8.2**: `wc -l src/renderer/src/features/boards/BoardComponents.tsx` ≤ 50

- **TR-rule-8.3**: 现有 features/\* 其他文件（settings/SettingsPage, projects/ProjectComponents, search/SearchDialog, tags/TagManager, filters/CardStatusFilters）中 `import { xxx } from '../boards/BoardComponents'` 仍能解析到相同符号

***

## Task 9: 抽离视图 UI 组件 + AppLayout（BoardsView/InboxView/ImportantView/OverdueScheduleView/TagsView + CardEditorPopover + BoardEditorModal）

**Status: pending**
**Priority: high**
**Dependencies: T8**
**Covers AC: AC-rule-3, AC-rubric-1, AC-rubric-2**

### 范围

9.1 `layouts/AppLayout.tsx`：顶部导航栏按钮（FormOutlined/PushpinOutlined/MailOutlined/TagsOutlined/LineChartOutlined/Search/TagOutlined）、历史提示 historyNotice、TooltipPortal、children 渲染
9.2 `features/boards/BoardEditorModal.tsx`：editingBoard 相关的重命名/新建弹窗
9.3 `features/boards/CardEditorPopover.tsx`：editingCard + editingCardAnchor 的卡片详情编辑器（标题/内容/标签/时间/重复/父子/删除）
9.4 `features/boards/BoardsView.tsx`：view === 'boards' 的主视图（ProjectBar、InboxHeader、boards viewport + visibleBoards 遍历 + 拖拽 + AddBoard 按钮 + tagView 渲染分支）
9.5 `features/inbox/InboxView.tsx`：view === 'inbox' 的收件箱视图
9.6 `features/important/ImportantView.tsx`：view === 'flagged' 的重要视图（includeCompleted + importantProjectIds + importantChildDisplay）
9.7 `features/overdue/OverdueScheduleView.tsx`：view === 'overdue'（scheduleTab 三 Tab + overdueProjectIds/overdueFlaggedOnly/overdueChildDisplay + scheduledCards）
9.8 `features/tags/TagsView.tsx`：view === 'tags'（tagBoard + TagProjectFilter + 标签树 + tagCardStatus）
9.9 App.tsx 中 return 改为 `<AppLayout> {switch(view) {…}} </AppLayout>`，把对应视图替换为组件

### Test Requirements

- **TR-rule-9.1**: `npm run typecheck` 0 错误

- **TR-rule-9.2**: `wc -l src/renderer/src/App.tsx` ≤ 500

- **TR-rule-9.3**: 7 个新视图/布局组件文件均存在且每个 ≤ 400 行（CardEditorPopover 允许到 450 行，因为表单字段多）

***

## Task 10: 拆分 styles.css → styles/\*.css

**Status: pending**
**Priority: medium**
**Dependencies: T9**（可与 T9 并行）
**Covers AC: AC-rule-3, AC-rule-4, AC-rubric-4, NFR2/NFR3**

### 范围

10.1 创建 `src/renderer/src/styles/` 目录，拆分 base/layout/board/card/components/project/tag/settings/search/statistics/focus 共 11 个 CSS 文件
10.2 创建 `src/renderer/src/styles/index.css`，按 **base → layout → board → card → components → project → tag → settings → search → statistics → focus** 顺序 `@import './xxx.css'`
10.3 修改 `src/renderer/src/main.tsx` 中的 `import './styles.css'` → `import './styles/index.css'`
10.4 原 `styles.css` 可备份为 `styles.css.bak`（可选，但构建时必须已不再被引用）

### Test Requirements

- **TR-rule-10.1**: `npm run typecheck` 0 错误

- **TR-rule-10.2**: `npm run build` 成功；在产物 out/renderer/assets 中搜索 `.board-column` / `.card` / `.icon-button` 三个类名确认 CSS 均被打包（或构建日志无报错）

- **TR-rubric-10.3 - 样式拆分完整性（0-2，阈值 1）**

  - 2: 10+ .css 文件存在；index.css 按正确顺序引入；`grep -c @import` = 文件数量

  - 1: 5-9 个文件；引入顺序略有小问题但构建无报错

  - 0: 未拆或拆了 < 4 个文件

***

## Task 11: 收尾验证 + 修复发现项

**Status: pending**
**Priority: high**
**Dependencies: T3, T10**
**Covers AC: All final ACs**

### 范围

11.1 全量 `npm run typecheck` 并记录结果
11.2 全量 `npm run build` 并记录结果
11.3 对 `AC-rule-1` \~ `AC-rule-8` 逐条执行 grep/命令验证
11.4 对 `AC-rubric-1` \~ `AC-rubric-5` 打分并记录证据
11.5 检查未被引用的旧文件残留（重复定义的残片），清理之
11.6 如有构建失败或类型错误，修复后重试

### Test Requirements

- **TR-rule-11.1**: `npm run typecheck` 退出码 0

- **TR-rule-11.2**: `npm run build` 退出码 0

- **TR-rule-11.3**: 所有 rule 类型 AC 有独立可复现命令验证结果，且为 pass

- **TR-rule-11.4**: 所有 rubric 类型 AC 分数 ≥ 阈值

***

## 任务汇总与优先级排序（执行顺序）

| 顺序 | 任务                                  | 优先级    | 预估改动文件数              |
| -- | ----------------------------------- | ------ | -------------------- |
| 1  | T1 shared 共享层                       | high   | \~20 新文件 + 3 旧文件修改   |
| 2  | T2 main/storage 拆分                  | high   | 8 新文件 + 1 旧文件瘦身      |
| 3  | T3 main 进程拆分                        | medium | 8 新文件 + 1 旧文件瘦身      |
| 4  | T4 useUndoRedo + useHoverTooltip    | high   | 2 新 + App.tsx        |
| 5  | T5 其他 4 个 Hooks                     | high   | 4 新 + App.tsx        |
| 6  | T6 useFocusTimer                    | high   | 1 新 + App.tsx        |
| 7  | T7 useBoardDerivedData + operations | high   | \~5 新 + App.tsx      |
| 8  | T8 BoardComponents 拆分               | high   | 6 新 + 旧文件瘦身          |
| 9  | T9 视图组件 + AppLayout                 | high   | 8 新 + App.tsx        |
| 10 | T10 styles.css 拆分                   | medium | 12 新 + main.tsx 1 行改 |
| 11 | T11 收尾验证                            | high   | -                    |

