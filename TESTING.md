# YishanKanban testing

[使用场景测试与故障复现](docs/qa.md) · `npm run qa`

[长期存储增长验收标准](docs/qa.md#长期存储增长验收标准) · `npm run qa -- storage 1729 100000`。自动回归覆盖字段历史、空同步和双端确认后的存储增长。发布前另核对百万级容量、离线重连和十年模拟。

## Sync regression workflow

The Mac sync suite exercises the live Electron bottom bar against controlled IPC responses. The iOS simulator suite uses the app session and a loopback object store, including two HTTP 403 responses. Run both suites serially for sync feedback changes. Each report must include its SYNC-RECOVERY evidence exactly once. Missing evidence fails the command. The simulator uses test access state and cannot verify real purchases, network availability or physical taps.

Run `npm run test:sync` after changing sync, workspace lifecycle or background scheduling. This exercises TypeScript, two disposable SQLite databases, the S3-compatible in-memory bridge, Go and Swift. It includes a virtual 24-hour clock. Run the following separately on a Mac with Xcode.

- `npm run test:sync:simulator` creates its own simulator and uses only loopback storage. Run `npm run build:kernel:ios` first if the framework stamp is stale.
- `npm run test:sync:soak -- 1` checks the real-time harness for one minute. Omit `-- 1` for a 24-hour desktop scheduler run.
- Find the replay command, per-stage logs and results under `test-results/qa/`. Keep the first failed report when rerunning. Run suites serially because the compiled contract tests share an output directory.

The quick QA path exercises the V2 bridge after contract tests. Integration includes Swift and iOS interaction checks. Release also runs the disposable simulator scenario. Keep physical-device, sleep and real-provider observations distinct from simulation. See [同步回归流程](docs/qa.md#同步回归流程).

## Mac and iOS compatibility

Use `npm run check:cross-platform` for the Mac release baseline. Both `dist:mac` and `dist:mas` run this check before packaging. It uses disposable databases and an in-memory object store. It does not publish an app or connect to a production bucket.

The workspace version and shared settings live in `contracts/kernel/v1/schema.json`. Run `npm run generate:kernel-contracts` after changes. Verify Mac → Kernel → Mac saves in `tests/kernel-compat/writeCompatibility.ts`. Test bootstrap recovery separately in `tests/contracts/crossPlatformBootstrap.test.ts`.

Run `npm run check:kernel-sharing` for static coverage. Run `npm run test:e2e` with the default Kernel configuration for desktop behavior. Keep compound note saves and generated tasks in one transaction. See [shared Kernel gates](docs/architecture/shared-kernel-roadmap.md).

For changes to Go mobile code, rebuild with `npm run build:kernel:ios` and run `npm run check:kernel:ios:integration`. These steps check the local framework without distributing an iOS app.

## Electron end-to-end tests

The Playwright suite launches the real built Electron application in a hidden background window. Every test receives a new temporary Electron `userData` directory, and the fixture verifies that the app is using that directory before the test can interact with it. The directory is removed after the test, so E2E runs do not read or modify the normal YishanKanban workspace registry.

Run the release-style suite before committing a UI or persistence change:

```bash
npm run test:e2e
```

For local debugging with a visible Electron window:

```bash
npm run test:e2e:headed
```

Timing runs with `YS_UI_TIMINGS=1` disable screenshots, video and tracing. Ordinary failure diagnostics use `test-results/`. The HTML report is written to `playwright-report/`. Both locations are ignored by Git.

## What belongs in E2E coverage

Add or extend a Playwright regression whenever a defect depends on real user interaction or crosses renderer, IPC, and SQLite boundaries. High-value examples include:

- creating or editing data and checking it again after reload;
- menus, dialogs, focus handling, keyboard shortcuts, and navigation;
- workspace switching and settings persistence;
- pagination, filtering, and SQLite-backed totals;
- note editing and task/note synchronization.

Keep pure calculations and normalization rules in fast unit or contract tests. E2E tests should cover a small number of critical user journeys rather than every visual variation.

## Test authoring rules

- Import `test` and `expect` from `tests/e2e/fixtures.ts`.
- Prefer accessible roles and names over CSS selectors. Use a CSS selector only for a stable structural surface that has no accessible equivalent.
- Do not point a test at an existing workspace or a user-selected SQLite file.
- Keep the suite serial (`workers: 1`) because Electron owns process-wide shortcuts, tray state, and a single-instance lock.
- Assert the persisted result after reload when testing a write; a transient UI update alone is not sufficient.

## Interaction performance on Mac and iOS

Run `npm run test:performance` or `npm run qa -- performance` on a Mac with Xcode, an installed compatible iOS simulator runtime, the mobile build tools and Electron dependencies. The runner creates disposable Electron profiles, SQLite fixtures and a fresh simulator. It rebuilds both kernels from source. Never point these tests at an existing simulator, phone or personal workspace. The simulator needs no cloud account.

Inspect `test-results/qa/performance-*/report.md`, `results.json` and the linked logs. The replay command records the seed. The performance run uses one Playwright worker and no retries. `qa quick` also checks the SQL plan and completion sample. `qa ui` now includes completion, parent confirmation and typing. Existing integration and release suites keep their broader tests.

### Interaction recovery matrix

Apply this sequence to each changed workflow on both platforms. Use the same session and target through recovery. Record the trigger, injected failure, feedback, request count and final state. Explain any inapplicable stage.

| Stage | Required evidence |
|---|---|
| Normal | Use the public entry point. Verify visible progress or immediate completion, the expected result and one effect per intended action. |
| Failure | Inject a relevant failure such as denied access, timeout, invalid data or a rejected write. Assert actionable feedback, no false success, preserved input, and no partial writes. |
| Another action | Act while busy and retry through the failed control. Force a second failure. Verify renewed feedback, a reachable retry, and no duplicate work. Exercise cancellation, background work and stale replies where applicable. |
| Recovery | Remove the fault and retry without restarting. Verify progress ends, old errors disappear, unrelated notices and navigation survive, and persisted data is correct after reopening. For sync verify peer data and conflicts. |

Separate UI input, model assertions, storage checks and real-device observations in the report. Keep automatic runner retries off. A user retry within the case is part of the scenario. Retain the first failure and investigate it before rerunning.

### Interaction stability matrix

Check the transition from input through the last pending response, including rollback. A correct final database value alone cannot pass an interaction test. For each affected surface run the applicable rows on Mac and iOS. Record exclusions with a reason.

| Scenario | Required evidence |
|---|---|
| Complete, reopen or delete | Check immediate feedback, final visibility under the current filter and the authoritative saved state. Count writes, page reads, summaries and broader reloads separately. Reject duplicate commands or fresh discovery of an unchanged project. |
| Repeated input | Exercise consecutive distinct cards and duplicate taps on an in-flight action. Verify that each intended mutation commits once. A cancelled confirmation must leave the data untouched. |
| Slow, failed or reordered work | Inject a delay or keep a request pending across user input. Verify that rollback restores the affected row, preserves later input and ignores stale replies. Check for empty states and blocking spinners throughout the wait. |
| Scroll, focus and hierarchy | Start at a nonzero scroll offset. Track a visible unaffected row above the change. Allow at most one CSS pixel on Mac or one point on iOS for layout rounding. Keep the same row mounted. Check selection and expanded or folded branches across responses, including a second page. |
| Switch projects, filters or views | On same-scope refresh, replace rows only when the new page is ready. Check delayed discovery, repeated resident navigation, failure and retry. An intentional scope change must keep private and unrelated data out of the new results. |
| Edit, search and continuous input | Include IME composition, consecutive saves and out-of-order results. Assert the latest text, caret or selection and layout while typing. Check the stored result after reopening. |

For completion, use an unchanged neighbor as the anchor. A removed row and the legitimate shift of rows below it are expected. Reject any sampled blank frame, lost anchor, unintended replacement, blocking reload, duplicate write or stale result. Debounced counts, one authorized refresh per observed revision and explicitly requested pagination are distinct operations. Set the expected operations before a run. Do not conceal failures by averaging across samples or increasing timeouts.

- Mac uses a disposable Electron workspace with 180 tasks, three successive completions and a 180 ms delay on each write. The test samples geometry and DOM identity with requestAnimationFrame through 300 ms after the last removal. It requires three feedback samples within 100 ms each, removal within 400 ms each, three writes and zero hierarchy, shell or page reloads during this window. A separate rejected-write test changes selection and folds another branch while the write is pending. Run the focused test after building Electron with `YS_UI_TIMINGS=1 npx playwright test tests/e2e/completion-feedback.spec.ts tests/e2e/project-switch-stability.spec.ts tests/e2e/kanban-layout-stability.spec.ts tests/e2e/task-content-enter.spec.ts --workers=1 --retries=0 --reporter=list`.
- Swift runs with `npm run test:kernel:swift`. Observe every published page and loading transition, the committed revision and transport calls. The repeated-tap test injects 80 ms of read latency and checks a single page replacement, a single execution-context lookup and a single patch. Record feedback and settlement separately. The paging and failure tests also cover superseded reads. These are model tests.
- The isolated simulator in `npm run test:performance` renders the project status list in a YISHAN_PERF build. CADisplayLink samples a transparent marker on an unaffected row while the model completes the following row. Require at least three samples, no missing anchor, drift at most one point, disappearance without reappearance and a committed completion. This check observes view geometry. It does not synthesize a physical tap, inspect pixels or replace P5.
- Check the report against `electron.log`, `test-kernel-swift.log` and `interaction-ios.log`. Record sample counts, observed failures, maximum drift, first response, removal, operation counts, platform and fixture size. If the runner stops early, report unfinished stages separately. The PERF-10 coverage gate requires the named tests even when the measured timings look good.

### P0 measurement

- In Mac renderer DevTools, `await window.api.interactionSamples()` returns at most 128 preload and 128 main-process entries in chronological order. `at` is a millisecond time origin plus monotonic start. `ms` is duration. Inspect frame wait, long tasks, row removal, IPC, command admission and HTTP request separately. Intervals overlap. The next animation frame is a scheduling measurement, not proof of painted content. A detached row can be restored after rejection. Check persisted state separately.
- On iOS, inspect `InteractionMetrics.shared.snapshot()` in the debugger for the last 128 samples. Compare model, client, queue and bridge times on the same monotonic clock. Model timings cover application work and may include intentional feedback. The diagnostic simulator view runs against 1,000 tasks with 40 refreshes and 60 background reads, followed by edits and page checks. Its main-actor tick is a 10 ms timer interval. This is not a hardware frame benchmark.
- Fast paths sample one in 32. Keep slow calls (16 ms or more) and explicit feedback within the bounded buffers. The test preload takes all samples. Raw timings use fixed labels only, with no user content. Synthetic delay tests deliberately introduce 900/1400 ms calendar reads and a stalled/rejected write. Do not combine them with baseline samples.
- To inspect Go details on disposable data, run `cd kernel && go test -count=1 -trace=/tmp/yishan-interaction.trace ./internal/workspace -run '^TestInteractionCompletionBudget$'`, then `go tool trace /tmp/yishan-interaction.trace`. Trace regions distinguish transaction admission, validation/write, reminder work, linked notes and commit. Dispatch and read snapshot regions also appear when tracing server or mobilebridge tests. Go traces are diagnostic files and are never enabled by default.

### P1 initial targets in milliseconds

| Interaction | Target |
|---|---:|
| Mouse hover, menus and immediate control feedback | 50 |
| Create, edit, delete, pause, complete, reopen or expand | 100 |
| Filtered completion including intentional visual feedback | 400 |
| Move, filter, sort or open details | 150 |
| Project/view switch, ordinary note or search first page | 200 |
| Editor input | 16 |
| Calendar month, incremental statistics and Today suggestions | 300 |

The mobile editor check uses the shipped JavaScript bundle in touch Chromium. It checks all 40 inserted characters and enforces 16 ms synchronous input P95. It does not measure iOS keyboard latency. The 2,081-instance Mac branch test limits renderer tasks of 50 ms or longer to fewer than five during the scan.

The Mac report separates next-frame timings from IPC and completion removal. `electron.log` reports per-test bounded samples with nearest-rank P95/P99. Small samples show individual observations, not long-term percentiles. `interaction-ios.log` reports individual model calls, refresh distribution and timer gaps. The completion checks enforce 400 ms on isolated, unblocked tasks. The kernel check enforces a 100 ms P95 for 20 execution-context plus patch operations on 2,000 cards. Other targets guide investigation until calibrated on representative hardware. Avoid comparing debug simulator speed directly to production devices.

### P2 coverage

The ten architecture rules in AGENTS.md map to executable regression cases in `scripts/interaction-checks.mjs`. A missing test witness fails the performance run. These are representative checks, not a proof for every SQL statement or screen. For the compact reminder branch, inspect `interaction-kernel.log` for the actual SQLite plan. Scanning the bounded recursive result is allowed. Scanning an entire entity table is a failure. Keep correctness checks beside timing checks, including conflicts, intentional delays, late results, cancellation and rollback.

### P3–P5 性能验收

运行 `npm run test:performance`。正式发布检查也调用该命令。报告位于 `test-results/qa/performance-*/`，同一轮只用一个工作目录。不要同时启动其他性能套件。

- P3 在隔离库验证百万普通任务、百万精简实例、统计恢复、项目状态翻页、并发读写、同步中断和重复补算。混合场景单独运行 `npm run test:stress:mixed -- --interrupt-manifest`，使用内存对象存储。两份副本的最终数量、补算总数和并发期间的远端应用都必须通过。
- P4 将 56 个固定查询的序列化结果与 `tests/fixtures/performance/query-million-v1.json` 逐项比较。只允许人工审查业务变化后更新基准。用例改名、跳过、样本不全或超时都需要排查。查看 `query-audit.json` 和 `budgets.json`。交互上限取硬限制与参考耗时的 1.5 倍加噪声余量中的较小值。参考值来自本地 P0–P2 测试及首次优化后的百万测试。不同机器要单独校准。
- P5 真机验收在用户授权下单独进行。用 `python3 scripts/qa-workspace-copy.py` 创建当前工作区的一致性副本。脚本只读源库，在临时目录校验副本并生成测试配置。Mac 先构建最新内核和 Electron，再运行 `node scripts/qa-mac-interactions.mjs "$D" > "$D/mac.json"`，D 为脚本输出目录。该场景使用移山项目和视图看板，要求有三张可直接完成的任务。
- iPhone 使用相同提交的框架和 Debug 条件 `YISHAN_PERF`，仅安装独立标识 `com.seanran.yishankanban.p345qa`。确认该标识未被占用，再用 Xcode 设备工具向这个应用的 tmp 目录复制 probe.sqlite、probe.json。启动一次，读取 tmp/metrics.json 到 "$D/ios.json"。必须看到 state 为 ok。完成或中断都要卸载本次安装的独立测试应用，确认已移除。
- 用 `node scripts/qa-device-report.mjs "$D/mac.json" "$D/ios.json"` 输出汇总，随后清理本次临时目录。禁止保留个人工作区、原始路径和凭证。Mac 完成测到 DOM 移除，另查已提交状态。iPhone 完成测到模型反馈结束及权威读回。两者都包含约 320 毫秒视觉延迟。后台阶段按轮发起维护，不能假设每个操作都和写入重叠。首次调用单列，不能用热缓存结果替代。

## Electron performance

Run `npm run test:performance` for isolated project interactions, statistics invalidation and navigation. See the [phased architecture plan and measurement guide](docs/architecture/electron-performance.md) for report fields, targets and rollback criteria.

## Stability checks with disposable data

- Run `npm run build:kernel && node scripts/check-kernel-crash.mjs` to kill only the spawned test kernel after confirmed project writes. Reopen and replay the commands, then verify the project versions, outgoing operations, SQLite integrity and foreign keys. This exercises process loss after acknowledgement, not sudden power loss during a physical disk write.
- Run `npm run test:stress:mixed -- --long --interrupt-manifest --soak-seconds=180` for two isolated replicas, 100,000 initial cards, 4,002 recurrence slots and interrupted publication. Continuous mode starts after backfill. Each round adds one task, synchronizes both replicas and reads both pages. Set the duration in seconds to match the intended run. Every 30 seconds the script reports full round latency and Electron process RSS. The in-memory object store and both databases grow with writes. RSS includes retained test objects and excludes the Go children. Compare against the same workload before attributing growth to a leak.
- Run `npm run test:stress:mixed -- --notes-only` to exercise two temporary Kernel replicas with delayed storage, interrupted download, offline edits, missing manifest, lost acknowledgement and simultaneous reconnect. For an authorized live run use `YISHAN_STRESS_PROFILE='Yishan Kanban' npm run test:stress:mixed -- --notes-only --cloud`. Only synthetic data goes to the random stress prefix. Verify that independent edits survive, overlapping edits require explicit choices, both documents converge with one bound task, and the cloud log ends in cleaned and PASS. Faults are injected at the object-store boundary. This does not exercise a physical radio or the iOS UI.
- For authorized physical-device note tests build `go test -c -tags notecloud ./internal/workspace` from kernel for macOS and iOS. Use a dedicated development bundle on the phone. Bundle `scripts/note-cloud-device.ts` for Electron with external packages. Set `NOTE_CLOUD_DIR` to a private disposable directory for Electron and Mac. Run the helper once, copy only `ios.links` to the test app's Documents and start both binaries within 20 seconds. Always rerun the helper with `--finish` to verify cloud cleanup, including after interruption. Never log the signed links or copy the account configuration. Check both PASS results, interfaces, save times, queued replay, protection versions, task title and identical documents. This probes the shared Kernel over HTTPS, with a request-level offline fault and two database reopens. Record physical network switching separately.
- For authorized S3 checks use `YISHAN_STRESS_PROFILE='Yishan Kanban' npm run test:stress:mixed -- --long --cloud --interrupt-manifest` with the configured profile directory name. The script uses a unique stress prefix and synthetic data. Check for the interruption, recovery, identical counts, cleanup and PASS. Continuous mode is local only. If interrupted externally, inspect only the logged session prefix for leftover test objects.

For a 24-hour local run use `npm run test:stress:mixed -- --long --interrupt-manifest --soak-seconds=86400 --interval-ms=5000`. In continuous mode the interruption flag also rejects the manifest upload every fifth round, checks the durable pending queue and retries. The recovery counter excludes the initial pre-backfill interruption. Network failures are injected at the object store boundary. The test leaves system connectivity and sleep settings unchanged.

After building Electron, run `npx playwright test tests/e2e/system-resume.spec.ts --workers=1` on macOS. This pauses only the isolated Electron main process and emits power events with the window hidden. Verify actual hardware sleep and network reassociation separately.

## Device-local page state and conflict upgrades

The device-local fields inside `page_filter_settings` are defined in `contracts/kernel/v1/schema.json` under `x-local-page-fields`. Regenerate the policy with `npm run generate:kernel-contracts`. Verify both the local state and the serialized data whenever adding a preference. Today task membership, dates and priority remain shared. Navigation, page focus, layout and kanban height stay on the device.

On writable Kernel open, only known local paths are removed from unresolved conflict field lists. Pure local conflicts retain their original evidence and receive a resolution timestamp. A mixed record keeps its business fields and stays unresolved. Unclaimed uploads are filtered in the same transaction. Already claimed uploads retain their immutable retry identity and content. Updated recipients ignore their local-only fields. Historical cloud objects and user backups are left intact.

Use disposable workspaces for the upgrade test. Run `cd kernel && go test ./internal/workspace -run 'TestPageSyncLocalState|TestKanbanHeightLocalOnly'`. Run `npm run check:cross-platform` and the Electron test `tests/e2e/sync-conflict-dialog.spec.ts` after building. Confirm that internal paths stay hidden and choosing a business version still requires confirmation.

## P1 全局查询审计

```sh
cd kernel
go test ./internal/workspace -run '^TestQueryAudit(Mixed)?$' -count=1 -v
YS_QUERY_MILLION=1 go test ./internal/workspace -run '^TestQueryAudit$' -count=1 -timeout 8m -v
```

新增 `dispatch.IsRead` 入口时，在 `qa_query_audit_test.go` 增加对应的仓储调用。当前 54 个读入口另加智能推荐和历史逾期排序。每次在独立工作区创建一个项目、一个看板、一条规则和继承标签，默认生成 500 个精简实例，容量模式生成 2,000 批共 100 万个实例。每个用例独立开启读快照，记录调用耗时及返回值的 SHA-256 摘要。生成数据、开启快照、结果序列化和界面渲染均不计入单次查询耗时。用同一构建参数和同一输入比较摘要。冷构建和热查询分别报告，耗时对比时避免并发运行其他压测。

- 对照生成数量检查工作区、层级、状态、删除影响、标签与统计。截止时间恰好等于当前时刻的任务不算逾期。推进候选应取首个可执行实例，所有实例过期时推荐候选按截止时间倒序排列。
- 混合测试用单独修改、移除标签、删除、父级状态变化制造批次空位。对照展开视图检查搜索及跨页标签排序，对照逐条状态计算、全量统计检查聚合结果。
- 百万规模指任务数量。同步、提醒、习惯、笔记等入口在大任务库中检查基础读取开销，不能据此推断百万提醒、笔记或同步操作的性能。卡片定位用例定位单个实例，整棵子树的完整导出需另测。该测试不访问个人库或云服务。

## P2 层级增量与规则分页

```sh
cd kernel
go test ./internal/workspace -run 'TestHierarchy|TestPagedRuleMove|TestMixedOccurrenceReadPaths|TestCompactPageBounds' -count=1 -v
YS_QUERY_MILLION=1 YS_QUERY_WALK=1 go test ./internal/workspace -run '^TestHierarchyIncremental$' -count=1 -timeout 30m -v
YS_QUERY_MILLION=1 go test ./internal/workspace -run '^(TestCompactRuleMove|TestMixedRuleMove|TestFullyEditedRuleMove|TestRuleMoveExchange|TestFolderMoveDelayedRuns|TestInheritedBoardLifecycle|TestOwnedBoardScope)$' -count=1 -timeout 45m -v
```

独立工作区创建一条规则的 2,000 个批次，每批 500 条。分别记录规则首屏冷读、层级冷读与热读、摘要、筛选、游标续读和变更后的读取。首屏包含规则和最多 40 个子项，按子卡游标顺序续读，每页最多 100 条。容量测试需开启 `YS_QUERY_WALK` 遍历全部实例，逐条检查 ID、标题、标签与顺序，并报告最慢单页耗时。仅设置 `YS_QUERY_MILLION` 时抽测首、中、末页。页内保持同一读快照，跨页如有业务变更应刷新游标。

- 跨看板写入压测使用独立库的 100 万个精简实例。分别记录移出、重复提交、故障回滚、移回及清空本地计数后再移动的事务耗时，数据生成和校验另计。逐条汇总 ID、触发时间、批内位置及批次令牌的有序摘要，移动前后必须一致。核对看板计数、规则位置、旧快照、事件和 V2 待传数量。每次成功移动只产生一个规则事件，重复提交及失败不得追加事件或展开精简实例。
- 混合写入使用 90 万精简实例与 10 万独立编辑实例，后者包含 2 万已完成和 1 万软删除。核对全部编辑实例的原始 ID、标题、正文、重要标记、触发时间、排序、状态、删除时间、修改时间与版本。目标可见数量含规则为 990,001。重复命令和故障回滚后不得增加版本或事件，旧版本编辑必须被拒绝。小规模用例另对照增量统计与完整计算。
- 全编辑用例生成 100 万个实例，通过可写视图全部转成独立记录，再在隔离库为每条记录写入不同的标题和正文。包含 2 万个已完成实例及 1 万个软删除实例。按 ID 逐条对照原始记录，移动事务中严禁更新任何实例行的看板或版本。核对有效归属和版本、重放、故障回滚、重试、版本冲突及待传数量。单独报告造数与核对在内的测试时间，移动耗时仅计内核调用。
- 存量 slots2 升级需验证已有实例的首次移动、移动后编辑内容与状态、再移动、永久删除原看板及外键完整性。新工作区需覆盖移动后才首次编辑的实例、V2 初始化副本重开、锁定项目在卡片及元数据查询中均不可见。
- 独立小样本覆盖目录连带移动、编辑例外、删除空洞、计数触发器丢失、迟到批次和重复投递。双库 V2 测试使用内存传输，验证一端改标题、另一端移动后两端的位置、标题和数量一致。

- `cards.context.get` 的可选 `rulePages` 返回未读完的规则、实时有效子卡总数和续读游标。用 `cards.children.list` 传对应规则 ID、游标和空筛选继续，空游标表示该规则尚未读取。展示时如果切换筛选，从新条件第一页开始。普通卡片和目录的非规则后代沿用原有结构。
- 层级缓存仅保存在内核进程中，按实际存活实例计数，复用设备本地统计分区版本。每 16 批为一个版本分区。时钟变化按截止时间边界重新判定，缺少版本观察触发器时直接读库。缓存上限为 32,768 个批次，启动不预扫描。
- 必须对照展开后的 SQL 汇总校验追加、完成、删除后的结果。覆盖父级汇总、回滚、旧快照、并发读取、隐私锁定、触发器缺失、串行与并行筛选、跨看板移动未加载子卡。测试库及修改均使用临时目录。

## Go Kernel 增量统计

```sh
cd kernel
go test ./internal/workspace -run 'TestStatistics' -count=1
YS_STATS_MILLION=1 go test ./internal/workspace -run '^TestStatistics(Compact)?Million$' -count=1 -v
```

普通任务测试按每个看板 1 万张逐步填充至 100 个看板。精简实例测试在同一看板内使用 2,000 批、每批 500 个实例，再通过内核的远端应用路径追加和重放一批。测试使用独立临时工作区，不连接云端。

分别记录索引构建、20 次热查询平均值、单卡修改到新结果、远端追加到新结果、积压与复盘的首次和重复查询。百万级总览热查、单卡增量、追加与预热后的积压查询各限 200 毫秒。构建时间单列，不能用热查代替冷启动或 Electron 页面显示耗时。普通任务首次构建和后续扩容时的新分区构建要分别解读。

以同一工作区的原始 SQL 汇总为基准。对照普通与重复任务、日期边界、状态、顺序执行、依赖、标签与项目、时段复盘、积压、锁定、事务回滚及旧读快照。触发器缺失时须回退到全量汇总，重新安装后首次读取须重建。

桌面端把统计时间线分区保存在系统缓存目录的 YishanKanban/statistics 下。普通启动不读缓存文件，首次使用或预热时才校验和恢复。SQLite 中的 local_stats_revision 和 local_stats_chunks 只保存设备本地版本标记，不生成同步操作。Go 和 Electron 的整库初始化导出均移除这些表及其触发器。普通卡片以看板为重算单位，精简实例按看板和每 16 个批次分组。层级、依赖、串行执行、隐私范围或结构变化可触发更广泛的重算。桌面写入内核启动 15 秒后尝试一次后台预热，用户先进入统计时会按需构建。

持久化回归使用第二个独立连接打开同一测试库，记录数据库打开、恢复耗时、命中分区及文件大小。必须核对完整查询结果，覆盖回滚、异地写入、同一备份分叉、单分区损坏与导出副本清理。时间窗口相关的复盘结果只保留在内存。校验值用于检测损坏，缓存与工作区同属本机信任范围。移除缓存后，下次查询自动重建。

### 持久化搜索索引回归

- 在 `kernel` 目录运行 `go test -count=1 ./internal/workspace -run 'Search|Bootstrap'`。覆盖旧式重复实例、精简实例、单独修改的标题、删除、可见范围变更、触发器缺失重建以及同步初始化副本清理。
- Mac 与 iOS 分别使用同一工作区的隔离副本。保留各端原有项目可见范围，禁止把隐私范围不同的总数直接比对。用同一高频短词切换合并重复，至少核对前两页总数、逐项 ID 和顺序。单独检查更新尚未处理时的结果。
- 首次建索引和重启复用分开计时。交替打开未建和已建副本，清空进程内缓存后测量。区分应用外壳、工作区打开、首次搜索、翻页和渲染。记录系统负载与慢样本。后台构建结束前不应阻塞打开工作区。
- 独立 iOS 性能诊断版可在临时配置中传入字符串字段 `searchProbe` 和 `waitForSearchIndex`。后者为 `"true"` 时会在搜索后保留 12 秒的空闲窗口。强制结束并重开同一诊断版验证持久化，保留原副本，禁止重传覆盖。仅保留汇总耗时，清理诊断容器及包含真实数据的临时文件。
