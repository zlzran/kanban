# Cardex/Vistask 代码拆分重构规格说明

创建日期：2026-09-03
仓库根目录：/Users/ranshaoqiang/Documents/ChatGPT/Cardex

***

## 1. 问题陈述

当前项目存在以下问题，导致修改代码时 token 消耗过高、维护风险大、潜在 bug 不易发现：

1. **超大文件集中**：App.tsx（2387 行）、BoardComponents.tsx（1127 行）、storage.ts（1007 行）、styles.css（1526 行）、main/index.ts（417 行）单文件承载了过多职责，单次改动需要让模型读取大量无关上下文。
2. **重复代码**：

   - `setScaledDragPreview` 在 App.tsx（完整 79 行版）和 BoardComponents.tsx（简化 48 行版）各有一份，逻辑细微不一致。

   - `normalizeThemePalette / normalizeThemeSettings / DEFAULT_SHORTCUTS / DEFAULT_THEME_PALETTE` 在 App.tsx（renderer 进程）和 storage.ts（main 进程）各有一份，两边分别维护易产生漂移。
3. **职责混杂**：

   - App.tsx 同时负责：全局状态、20+ useEffect、派生数据计算、撤销重做、悬停提示、拖拽逻辑、业务操作、各视图 JSX 渲染。

   - storage.ts 同时负责：类型定义、schema 迁移、连接管理、读写事务、数据库切换。

   - BoardComponents.tsx 同时负责：工具函数、纯逻辑、多个 UI 组件。
4. **类型定义分散**：所有共享类型放在 `preload/index.d.ts` 的全局声明里，发现与导航成本高。

## 2. 用户与目标

**用户**：Cardex/Vistask 的主要维护者（使用基于 LLM 的代码助手）。

**主要目标**：

- 降低后续每次改动代码时的上下文读取量（token 消耗）。

- 消除所有可识别的重复代码，修正在重复实现中已经产生的逻辑不一致（潜在 bug）。

- 不改变任何运行时行为、UI 表现、数据格式与持久化结果。

## 3. 非目标

本次重构明确不做以下事情：

- 不修改业务逻辑（例如卡片流转规则、看板筛选语义、番茄钟时长算法、SQLite 表结构）。

- 不引入新的第三方依赖（不新增 state 管理库、不引入 CSS in JS、不换数据库驱动）。

- 不做视觉重设计或交互重构。

- 不调整 package.json scripts、tsconfig、electron.vite.config。

- 不处理 build/、scripts/、node\_modules/ 目录。

- 不做测试代码新增（项目暂无单测框架），仅通过 typecheck + 构建验证。

## 4. 功能需求（FR）

> 所有 FR 均以「不改变行为」为前提。

- FR1：`src/shared/types/` 提供按领域拆分的类型文件（card、board、project、tag、theme、shortcut、display、app、search），并通过 `index.ts` 统一导出。

- FR2：`src/shared/constants/` 和 `src/shared/utils/` 提供之前在多个地方重复定义的常量与工具函数，确保全仓库只存在一份。

- FR3：`src/shared/normalizers/` 提供主题/快捷键/状态规范化函数，main 进程和 renderer 进程均从同一处 import。

- FR4：`src/main/storage/` 拆分为 connection、schema、types、normalizers、writer、reader、databaseManager 多文件，原 storage.ts 仅保留 re-export。

- FR5：`src/main/` 新增 `windows/`、`system/`、`ipc/` 子目录，将 mainWindow、quickInboxWindow、Tray、Dock、Shortcuts、IPC handlers 独立拆分。

- FR6：`src/renderer/src/hooks/` 新增 useUndoRedo、useHoverTooltip、useKeyboardShortcuts、useAutosave、useRepeatExpander、useFocusTimer、useBoardDerivedData、useBoardsViewport 等 Hooks，从 App.tsx 中抽走对应 useEffect/state。

- FR7：`src/renderer/src/operations/` 新增 board/card/project/tagView 操作层，从 App.tsx 中抽走 setState 业务函数。

- FR8：`src/renderer/src/features/boards/` 拆分为 BoardsView、BoardColumn、CardList、CardItem、CardEditorPopover、BoardEditorModal、TagProjectFilter、BoardDisplayAction 等独立文件，原 BoardComponents.tsx 仅保留 re-export。

- FR9：`src/renderer/src/features/` 新增 inbox/ImportantView\.tsx、inbox/InboxView\.tsx、overdue/OverdueScheduleView\.tsx、tags/TagsView\.tsx 视图组件。

- FR10：`src/renderer/src/layouts/AppLayout.tsx` 承载顶部导航、历史提示、悬停 Tooltip Portal 壳层。

- FR11：`src/renderer/src/styles/` 按模块拆分为 base、layout、board、card、components、project、tag、settings、search、statistics、focus，由 index.css 按顺序 @import。

- FR12：`preload/index.d.ts` 保留对外全局声明能力，但具体类型体改从 `src/shared/types` 引入或 re-export，不再重复书写。

## 5. 非功能需求（NFR）

- NFR1（行为一致性）：对于所有现存功能，外部可观测行为必须保持不变（持久化文件格式、窗口尺寸、键盘快捷键、拖拽结果、渲染输出、IPC 通道名）。

- NFR2（无类型回归）：`npm run typecheck`（`tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json`）必须 0 错误。

- NFR3（构建通过）：`npm run build`（`typecheck && electron-vite build`）必须成功，out/ 产物可生成。

- NFR4（重复代码消除）：代码库中不再存在同一逻辑的两份以上独立实现；关键对照项：`setScaledDragPreview`、`normalizeThemePalette`、`normalizeThemeSettings`、`DEFAULT_SHORTCUTS`、`DEFAULT_THEME_PALETTE`。

- NFR5（单文件上限）：除 CSS 外，新的源码文件原则上不超过 400 行；原超过 600 行的文件（App.tsx、BoardComponents.tsx、storage.ts、SettingsPage.tsx）中，至少前三者必须显著降低行数（目标 App.tsx ≤ 500，BoardComponents.tsx ≤ 100，storage.ts ≤ 50）。

- NFR6（导入路径正确）：所有 import 必须指向真实存在的文件路径；不得依赖 node\_modules 之外路径的别名映射而不配置（除现有 tsconfig paths 已支持者外）。

- NFR7（渐进可回滚）：拆分过程以「小步可验证」的顺序推进，每完成一块即可独立通过 typecheck；若中途中断，已完成部分不应破坏仓库构建。

## 6. 约束、依赖与假设

- 约束 C1：Electron 进程间文件加载约定保持不变（preload/index.js、renderer/index.html、main/index.js）。

- 约束 C2：TypeScript 编译目标与 moduleResolution 保持现状（不新增 path alias 配置）。

- 约束 C3：不修改 Electron 版本与 React 版本 API 使用方式。

- 依赖 D1：`package.json` 中现有依赖完整可用（`npm install` 已执行）。

- 假设 A1：用户运行环境为 macOS（项目 README 已声明），相关 Dock/Tray 代码无需跨平台修改。

- 假设 A2：项目当前 `npm run typecheck` 与 `npm run build` 可通过。

## 7. 开放问题

> 本规格阶段无开放问题。若实现过程中发现需要改变 AC，将返回 Specify 阶段更新本文档并重新审批。

***

## 8. 验收标准（Acceptance Criteria）

### rule 类型（客观可验证二元条件）

- **AC-rule-1**：仓库中不存在两处以上内容相同或等价的 `setScaledDragPreview` 函数实现。验证方式：对 `src/` 执行 `grep -rn "setScaledDragPreview" --include="*.ts" --include="*.tsx"`，函数定义处 ≤ 1 个（调用处不限）。

- **AC-rule-2**：仓库中 `normalizeThemePalette`、`normalizeThemeSettings`、`DEFAULT_SHORTCUTS`、`DEFAULT_THEME_PALETTE` 各仅存在一份定义；各自 grep 结果中 definition 行 ≤ 1（grep 函数签名/常量赋值行）。

- **AC-rule-3**：`npm run typecheck` 执行退出码为 0，输出中无 `error TS` 字样。

- **AC-rule-4**：`npm run build` 执行退出码为 0，out/main/index.js、out/preload/index.js、out/renderer/index.html 均存在。

- **AC-rule-5**：原 `src/main/storage.ts` 的 9 个具名导出（initializeStorage、closeStorage、addQuickInboxCard、createDatabase、selectExistingDatabase、switchDatabase、getDatabaseInfo、loadBoardState、saveBoardState）仍能被 `import { … } from './storage'` 正常解析，且 main/index.ts 中 import 语句无需修改路径。

- **AC-rule-6**：`window.api` 上暴露的所有方法名（见 preload/index.d.ts）与 IPC 通道名（main/index.ts 中 ipcMain.handle 的第一个参数）保持一一对应，不增不减。

- **AC-rule-7**：SQLite schema（CREATE TABLE 语句）相较重构前无变化；可通过 `diff <(old ensureSchema) <(new ensureSchema)` 或比对 PRAGMA table\_info 的期望结果验证。

- **AC-rule-8**：所有从旧文件中移出的具名导出，旧文件保留 re-export（或直接保留薄封装），确保下游 import 路径不报错。典型需保持兼容的旧入口：`BoardComponents.tsx`、`storage.ts`。

### rubric 类型（评估维度）

- **AC-rubric-1 - App.tsx 瘦身（阈值 2，满分 2）**

  - `2`: App.tsx ≤ 500 行；所有 useEffect 已被 Hooks 层承接；业务 setState 已被 operations 承接；UI 视图壳层已被 layouts/features 子组件承接。

  - `1`: 500 < App.tsx ≤ 900 行，主要 useEffect 已抽走，视图组件仍有部分内联。

  - `0`: App.tsx > 900 行，或未抽任何 Hook / operations。

  - 证据源：`wc -l src/renderer/src/App.tsx` 输出 + 文件结构抽查。

- **AC-rubric-2 - 单文件职责纯度（阈值 2，满分 2）**

  - `2`: 新拆分的文件 80% 以上符合其文件名职责（例如 `hooks/useFocusTimer.ts` 只包含 Focus Timer 相关的 Hook，不混入卡片编辑器 UI）；BoardComponents、storage、main/index 三个旧入口已被薄壳化（re-export 或骨架）。

  - `1`: 基本职责正确，但 1-2 个文件仍有少量跨职责代码（例如 BoardComponents 中还保留了部分工具函数）。

  - `0`: 仍有多个 600+ 行职责混杂文件未拆分。

  - 证据源：抽查拆分后的 10 个关键文件内容与文件名匹配度。

- **AC-rubric-3 - 类型与常量共享（阈值 2，满分 2）**

  - `2`: `src/shared/types` 已按领域拆分，main 与 renderer 都从该处 import；`preload/index.d.ts` 不再重复具体字段体，仅保留 Window\.api 的桥接声明；shared/constants 与 shared/normalizers 被两边实际引用（通过 grep import 路径验证）。

  - `1`: 类型拆分完成，但 main/storage 仍内联使用了 Stored\* 类型，未完整复用 shared/types。

  - `0`: shared 目录未建立或未被实际引用。

  - 证据源：`grep -rn "from '../../shared" src/main src/renderer | head -20` 非空，且 `src/shared/types/index.ts` 存在。

- **AC-rubric-4 - 样式拆分有序性（阈值 1，满分 2）**

  - `2`: `src/renderer/src/styles/` 下存在 8 个以上按模块命名的 .css 文件，且 `index.css` 中按 base → layout → board/card → components → feature 的顺序 @import；styles.css 被替换或清空后不影响构建。

  - `1`: 已拆分为 4-7 个文件，顺序基本正确。

  - `0`: 仍使用 1500+ 行的单体 styles.css，未做任何拆分。

  - 证据源：`ls src/renderer/src/styles/*.css | wc -l` + index.css 内容检查。

- **AC-rubric-5 - 风险控制与增量验证（阈值 2，满分 2）**

  - `2`: 实现过程中每完成一个任务（例如 main/storage 拆分 → hooks 拆分 → UI 组件拆分）均各自有独立的 typecheck 通过证据；至少保留 6 次以上中间验证记录。

  - `1`: 大部分任务有中间 typecheck 记录，但有 1-2 次合并验证。

  - `0`: 仅最后一次性验证，无中间阶段性证据。

  - 证据源：tasks.md 中每个 completed 任务的 Completion Evidence 段包含对应 typecheck/build 命令输出。

