# Go Kernel migration

当前运行边界与验收记录见[共享内核路线图](shared-kernel-roadmap.md)。下文保留各阶段迁移记录。M5 已移除内核开关、影子读取以及已迁移操作在调用失败后改用桌面实现的行为。

跨实体批处理、软删除和笔记元数据由共享 Go 分发层处理。桌面存储模块保留测试对照实现，这些入口不再通过桌面存储层导出。

## Target architecture

YishanKanban keeps its macOS Electron + React client and adds a native SwiftUI iOS client. Both clients consume the same Go Kernel business API. The iOS note editor is the deliberate exception: it embeds the existing web block editor in `WKWebView` while the surrounding UI remains native SwiftUI.

The kernel owns platform-neutral business behavior and workspace persistence. SQLite remains the authoritative local YishanKanban format. Each device has its own local database; cross-device collaboration happens through synchronization rather than by sharing a live SQLite file.

```text
macOS React UI ─┐
                ├─ versioned Kernel API ─ Go Kernel ─ SQLite
iOS SwiftUI UI ─┘                         └─ sync adapter ─ cloud
       └─ WKWebView block editor
```

On macOS, Electron owns the kernel process lifecycle and connects through a random loopback port with a per-launch token. On iOS, the same application/use-case packages are built as an XCFramework-facing library; transport glue is platform-specific, but business behavior is shared.

## Non-negotiable boundaries

- UI code never opens SQLite directly.
- The kernel does not import Electron, React, SwiftUI, DOM, or browser storage.
- Opening a workspace always uses it in place. Removing a workspace deletes only the app reference.
- Before first release, use one current schema. Preserve actual user data and update migrations, readers, writers, types, and normalizers together.
- Commands are idempotent and carry a command id. Events have a stable sequence/cursor.
- API errors are stable machine codes plus safe localized parameters; raw SQLite, IPC, stack, and OS errors never reach users.
- Block-note writes preserve the document, Markdown/plain-text projections, indexes, and references in one transaction.
- Keep the Electron implementation of an operation until the Kernel passes equivalent transaction and recovery tests.

## Migration phases

### 0. Freeze current behavior

- Record architecture decisions and invariants.
- Add executable contract tests for card normalization, lifecycle, recurrence, scheduling, hierarchy, and sync behavior.
- Add fixture workspaces for migration and compatibility checks.
- Do not let new kernel code write a real user workspace before this baseline is green.

### 1. Define the versioned boundary

- Specify `/v1` request, response, error, pagination, command-id, event-cursor, and capability contracts.
- Add generated TypeScript and Swift clients from the same schema.
- Introduce a macOS kernel runtime port while retaining the current Electron repository adapter.

### 2. First read-only vertical slice

- Kernel process lifecycle, authentication token, health, capability negotiation, and graceful shutdown.
- Open a copied fixture workspace read-only.
- Serve project/kanban shells and one bounded card page.
- Compare kernel results with the current Electron implementation in automated tests; the production UI still reads from the old path.

### 3. Command and event migration

- Move one mutation family at a time behind application ports.
- Emit ordered change events so React updates the minimum affected scope.
- Start with low-coupling settings/tag operations, then card CRUD/hierarchy, scheduling/recurrence, statistics/focus, and finally block notes/sync.
- Keep a feature-flagged fallback until the slice has passed compatibility, crash-recovery, and performance gates.

### 4. iOS client

- Build SwiftUI project/kanban/card flows against the stable kernel contract.
- Add the WKWebView block editor bridge with explicit document-version and flush acknowledgements.
- Add background-safe sync, file import/export, and iOS lifecycle handling.

### 5. Cutover and retirement

- Make Go the only persistence writer after full workspace parity and recovery testing.
- Retire duplicated code as each operation passes the release gates. Unreleased builds need no long-term downgrade support.

## Release gates

Every migrated slice must pass:

1. Contract tests on TypeScript and Go implementations with identical fixtures.
2. Data conversion, unsupported-version rejection, crash-during-write, missing-workspace, and corrupt-copy recovery tests.
3. Pagination and aggregate correctness on large workspaces.
4. No startup regression: first paint still reads only shell settings.
5. No user-visible behavior change unless explicitly approved.

## Current implementation status

### Mac release audit

Mac desktop builds now default to the Go Kernel for migrated operations. Unmigrated operations still use Electron SQLite. The following milestones record the rollout history.

| Area | Verified behavior | Remaining boundary |
| --- | --- | --- |
| Storage | Generated schema version and shared settings, guarded writes, current note indexes | Mac owns migration and backup. Kernel validates the declared version before writes. |
| Cards | Creation derives type mirrors from cardType and sends the same values to sync | SQL readers, filters and payloads still consume mirrored columns. |
| Notes | Cross-writer image properties, metadata, search, attachment manifests, unchanged block revisions | Task creation and first binding require one desktop transaction. |
| Sync | Per-entity rollback, device-local preferences, retry after failed S3 initialization | The object store test runs in memory. Two-device verification with a real bucket remains separate. |

Run `npm run check:cross-platform` before packaging. See `TESTING.md` for the development runtime and mobile framework checks.

### Implementation history

- Phase 0 architecture decision recorded.
- Zero-dependency TypeScript contract-test runner added.
- Initial lifecycle, compatibility-field, recurrence, and mutation invariants covered.
- Go toolchain installed and a token-authenticated, loopback-only `/v1/health` runtime added.
- A pure-Go SQLite adapter opens an explicitly supplied existing workspace in read-only mode.
- Stable-cursor project pages and complete lightweight kanban-shell reads are implemented and covered by fixture tests.
- Root-card stable-cursor pages now reproduce type/status filters, derived waiting state, serial/dependency blockers, tags, filtered child counts, and legacy-field normalization.
- A shared temporary SQLite fixture is now read through both the production Electron reader and the real loopback Go process. Kanban shells, first/next card pages, cursors, filters, tags, and child counts pass field-for-field comparison (with the explicit protocol `kanbanId` to legacy `boardId` adapter mapping).
- The runtime advertises `workspace.read` plus the migrated project, kanban, Tag, ordinary-card, habit, event, synchronization, and block-note capabilities when explicitly launched writable. Production UI remains on the Electron presentation layer while migrated writes use the Kernel behind the typed main-process adapter.
- Desktop and mobile use the shared Go dispatcher. The desktop adapter supplies authenticated, bounded HTTP requests.
- Tag create/patch commands are implemented behind the explicit `--allow-writes` launch gate. They use durable command-id replay, expected record versions, atomic entity/outbox/event transactions, and stable conflict errors.
- Tag writes now pass Electron/Go copy-on-write compatibility checks for final entity fields, record versions, coalesced sync-outbox semantics, command replay, and ordered change events.
- Event delivery now uses bounded long polling over the authenticated loopback channel. Consumers send the last applied sequence, receive only later events, abort immediately on shutdown, and retry transient failures from the same cursor. Compatibility tests cover a request waiting before a mutation, immediate delivery after commit, and reconnect/resume from the prior sequence.
- Project and tag writes use lazy Kernel startup, durable-command retry, record-version checks and workspace rebinding.
- Project commands preserve the legacy create/patch and sync-outbox semantics, emit project-scoped ordered events, and cover title, generated-name state, color, order, focus totals, lifecycle state, and optimistic record versions.
- Kanban create/patch commands now cover display metadata, status, execution mode, height, filters, version conflicts, sync outbox coalescing, and project/kanban-scoped events. Project inbox identifiers are validated and their fixed fields cannot be changed through the Kernel; layout height and filters remain configurable.
- The development runtime now snapshots the current durable event sequence before subscribing, then translates later Kernel events into the renderer's existing entity-scoped refresh messages. Migrated IPC handlers no longer emit a second synthetic notification, preventing duplicate refreshes while preserving the legacy path when the feature flag is off.
- Ordinary task creation is the first card mutation slice. Single and batch creates, task parent/child relationships, tags, scheduling fields, durable command replay, sync outbox rows, and card-scoped events go through the Kernel. Notes, directories, recurrence rules, and generated instances are deliberately routed to the legacy transactional writer until their specialized invariants migrate.
- Ordinary task patching now covers title/generated-title state, plain task content, mirrored execution/lifecycle status fields, importance, start/due/trigger timestamps, child execution mode, and incremental Tag assignment. Routing uses a narrow SQLite metadata lookup and automatically keeps unsupported card types or mutation fields on the legacy writer. Each applied Kernel patch performs optimistic version validation and atomically updates the card, Tag links, coalesced sync outbox, command replay record, and minimum-scope event. Note content and the synchronous window-close flush remain on the legacy note-safe path.
- Ordinary task and non-recurring directory ordering, reparenting, and cross-kanban movement are now migrated as a bounded idempotent batch. The Kernel validates the batch's final hierarchy rather than intermediate row order, rejects cycles and depths beyond 20 levels, accepts only task/directory parents that are not recurrence rules, and recursively moves persisted descendants that were not loaded by the renderer. Every explicit or inherited ownership change receives its own sync patch and minimum-scope event. Batches whose explicitly moved cards include notes, recurrence rules, or generated instances still fall back to the legacy hierarchy transaction.
- Non-recurring directory creation and task/directory conversion now use the ordinary card command path. Conversion requires the authoritative `cardType` and legacy `isDirectory` fields together. Entering directory mode atomically clears scheduling endpoints, importance, and focus aggregates so hidden task-only state cannot leak back later; converting back to a task does not invent replacement schedule values.
- Deleted ordinary task/directory restoration now runs as an idempotent Kernel command. It traverses the persisted branch cycle-safely and restores only the root plus descendants carrying the same deletion timestamp, preserving independently deleted or archived descendants. Every actually restored row receives its own version increment, sync patch, and scoped event.
- Permanent deletion of a deleted ordinary task/directory branch now runs as an idempotent Kernel command. Routing first proves through a narrow recursive SQLite lookup that the entire persisted branch contains only migrated task/directory entities; branches containing notes, recurrence rules, or generated instances stay on the legacy transaction. The Kernel emits a delete sync record and minimum-scope event for every removed entity before deleting the branch child-first.
- Project archive, soft deletion, and restoration now reuse the versioned Kernel project patch transaction, preserving inherited descendant lifecycle semantics without rewriting kanbans or cards. Data Management kanban restoration likewise uses the Kernel kanban patch command. Their existing renderer recurrence-resume workflow remains responsible for specialized recurrence-card adjustments, while the authoritative parent lifecycle fields, sync patch, and scoped event commit atomically in the Kernel.
- Permanent project and ordinary-kanban deletion now run through versioned idempotent Kernel commands. They require a prior archived/deleted lifecycle state, reject permanent deletion of fixed project inbox kanbans, enqueue the same parent-level permanent-delete tombstone used by the legacy writer, emit a scoped deletion event, and then rely on the workspace's established cascade/explicit project cleanup behavior for contained data.
- Ordinary-task scheduling now has a Kernel-side invariant in addition to renderer focus-loss validation. Creation and patch commands accept the existing local minute-precision and RFC3339 timestamp formats, allow either endpoint independently, and atomically reject malformed values or a due time earlier than the start time before any card, Tag, sync-outbox, event, or command-replay row changes.
- Existing recurrence-rule editing and initial ordinary-task/directory-to-rule conversion are now routed through the versioned card command when Kernel writes are enabled. Conversion requires the authoritative and legacy type fields together, rejects cards with active manually managed children, clears task-only schedule/importance/focus state, initializes serial rule behavior, and writes the rule plus sync patch atomically. The migrated edit field set covers pause state/time, interval and unit, occurrence start, weekday/month-day selections, automatic-abandon settings, and due-offset settings. The Kernel validates integer bounds, supported units (including second-based minute-rule due offsets), unique weekday/month-day values, and emits the normal scoped card event.
- Generated recurrence-instance creation and instance field/status updates now use Kernel commands when writes are enabled. The Kernel requires an active recurrence-rule parent in the same kanban, matching `parentId`/`generatedByRuleId`, a persisted trigger time, and the instance's own positive cycle interval/unit snapshot. It rejects duplicate active instances for the same rule and trigger, normalizes task-only compatibility fields, and writes the instance, inherited tags, sync outbox row, and scoped event in one transaction. Automatic expiration now persists the authoritative `abandoned`/`paused` status pair and change time through the versioned Kernel patch. Recurrence scheduling and the automatic-abandon time calculation remain shared TypeScript logic for this intermediate slice; moving those decisions into Go is still pending.
- Kernel now has pure, timezone-aware recurrence calculation for minute, hour, day, selected-weekday, and selected-month-day schedules, plus automatic-expiration evaluation based on each generated instance's captured cycle interval/unit. Contract-alignment tests cover strict next-occurrence behavior, alternating weeks, missing month dates, month-end clamping, and the historical day/hour cycle semantics. The renderer still invokes the TypeScript calculator until the next command-level expansion slice is connected.
- A bounded Kernel recurrence expansion planner now compares one rule against its persisted generated children and returns only missing trigger points plus instances whose captured cycles cross the automatic-pause threshold. It deduplicates existing triggers, caps historical/future discovery, and preserves the product invariant of at least two unfinished instances including a future occurrence. The following slice will consume this plan inside the SQLite mutation transaction.
- The planner is now consumed by a writable Kernel repository command. For one versioned rule it reads generated children, pauses expired instances, creates missing instances with inherited tags and captured cycle metadata, emits scoped events, appends sync outbox changes, and records the idempotent command response in one SQLite transaction. HTTP/client routing remains the final step before the renderer can replace its multi-write expansion path.
- The atomic recurrence command is now exposed through Kernel HTTP, the main-process runtime, typed IPC, and the renderer workspace adapter. With Kernel writes enabled, the foreground recurrence worker applies returned changed cards directly and skips its former per-card create/patch writes; without Kernel writes it retains the existing TypeScript expansion fallback.
- Due-rule discovery now also runs inside Kernel as a bounded lightweight query returning only rule ids and record versions. The renderer no longer loads full rule/child contexts merely to decide what should run; it requests atomic expansion for those ids and only inserts returned cards into already-resident kanbans. The legacy context query remains solely as the fallback when Kernel writes are disabled.
- Kernel-enabled recurrence scheduling now belongs to the Electron main process rather than a React effect. It runs a bounded maintenance pass after the foreground interaction grace period and on minute boundaries, consuming the optimistic versions returned by due-rule discovery without consulting renderer state. Kernel events refresh existing cards and insert newly generated instances only when their owning rule is already resident; paged and unvisited surfaces remain query-driven. The renderer timer is retained only for the legacy-write compatibility mode.
- Due-rule maintenance uses a stable rule-id cursor across minute-boundary passes. A workspace with more than one bounded page of continuously checkable rules therefore advances through every page instead of repeatedly selecting the first hundred; the cursor resets after the end and whenever the active workspace changes.
- Task-statistics aggregation is now implemented as the first read-only statistics slice in Kernel. It preserves project scoping, active lifecycle rules, completed-ancestor and completed-recurrence hiding, cycle-safe ancestry, serial/dependency/future-start waiting derivation, overdue/important counts, and period completion buckets. A real shared SQLite fixture compares the Go HTTP result field-for-field with the production Electron reader before this query is allowed to replace the UI data source.
- The existing statistics IPC now routes task aggregates through Kernel whenever the opt-in Kernel runtime is active. Startup/protocol/query failures fall back within the main process to the production Electron SQLite reader, so the renderer contract and Statistics page remain unchanged while the migrated path is exercised from `dev:kernel-writes`.
- Focus-history aggregation now follows the same path. Kernel returns total and today/week/month/year minute and decimal-pomodoro buckets, preserves project filtering, and excludes focus records owned by note cards. The existing statistics IPC uses it only while the opt-in runtime is active and otherwise, or on any Kernel failure, falls back to the Electron reader.
- Manual focus credit is the first migrated focus write. One idempotent Kernel transaction inserts the immutable focus record, derives its project ownership from the authoritative target, increments the card/kanban/project aggregate with decimal values, coalesces both sync changes, and emits scoped focus-record plus target events. Duplicate record ids never double-credit the aggregate. The existing IPC routes eligible records to Kernel in opt-in mode and retains the legacy transaction otherwise.
- Headless timer completion now uses the same transactional focus-credit core and additionally verifies the persisted focus identity/end time before clearing the `focus` app-state record. Thus recording, aggregate increments, sync/event creation, and timer-state clearing either commit together or not at all. A live renderer keeps its existing immediate completion presentation; only the no-window fallback routes through this Kernel command, with the legacy completion transaction retained if Kernel is unavailable.
- Focus timer state persistence now also uses an idempotent Kernel command for start, pause, resume, and clear operations. The state remains device-local app state (no sync outbox or workspace event), preserves no-op writes without increasing its record version, and falls back to the legacy writer if the opt-in Kernel process is unavailable.
- The v1 boundary now has one language-neutral JSON Schema authority covering all 72 implemented HTTP operations and the shared health/error/event/project/kanban/card/note/search wire models. A deterministic generator produces the TypeScript and Swift definitions; CI-style checks reject stale output, route drift, duplicate operation ids, and protocol-version mismatch. The existing TypeScript application contract re-exports the generated core instead of maintaining a second hand-written copy.
- The first iOS embedding proof is complete. A gomobile-compatible service wraps the same Go workspace repository with explicit open/close ownership and stable JSON operations, and builds a device-plus-simulator `Mobilebridge.xcframework`. The Swift package provides generated Codable models, an async actor client, a mockable transport, and an embedded-framework transport. Go lifecycle/read tests, Swift decoding tests, and a real iOS-simulator SDK joint typecheck cover the boundary. The bridge now binds health, project/kanban/card reads and writes, Tag writes, recurrence expansion, habits, synchronization, and block-note document load/save without changing the stable JSON ABI.
- Durable synchronization now runs through the Kernel boundary. Go owns workspace/replica identity, bounded outbox reads, upload acknowledgement and retry deferral, pull cursor persistence, durable inbox staging, core-entity application, conflict recording, runtime status, and minimum-scope change results. The macOS background runner uses this store behind the existing transport contract; iOS exposes the same operations through the stable gomobile JSON ABI and Swift actor. Go now applies `note_document` and `note_block` changes atomically with Markdown/plain-text projections, block lookup rows, entity references, card compatibility content, conflict versions, and sync state. The macOS close-handshake synchronous flush remains on the legacy synchronous path until the window-close protocol can become asynchronous without risking draft loss.
- Habits are the first remaining non-card core entity fully migrated. Go now owns bounded habit/check-in reads, streak and 30-day completion statistics, idempotent create/update/lifecycle commands, optimistic versions, scheduled-day validation, atomic check-ins, sync outbox rows, and scoped events. The Electron IPC surface keeps the same renderer contract and automatically falls back to the legacy implementation when Kernel writes are disabled or unavailable. Historical habits and check-ins are included in bounded sync-baseline seeding, and the same APIs are available to SwiftUI through the generated contract.
- The Kernel protocol now declares 76 checked HTTP routes and generated TypeScript/Swift models for synchronization, habits, block notes, global planning/important/Tag/project-status/search pages, scoped hierarchy/statistics, data management, references, shared app state, and core mutation results. Contract tests, Go repository/server/mobile-bridge tests, real Electron/Go read-write compatibility tests, Swift Package tests, and iOS-simulator joint typechecking pass for this slice.
- The first native SwiftUI feature module now consumes the embedded Kernel actor directly. It opens a user-selected workspace in place, provides project and kanban navigation, bounded root-card pagination, and ordinary task creation without importing Electron or renderer code. The future signed iOS application target only needs to supply security-scoped file ownership, application lifecycle, and platform services around this reusable feature surface.
- Calendar, Schedule, and Overdue are now page-scoped global-card queries owned by Go rather than renderer hydration. Calendar performs exact visible-range selection; Schedule preserves the today/future ascending then historical descending order; Overdue uses due-time ascending order. All three share project/status/importance filtering, derived waiting-state evaluation, hidden-ancestor exclusion, repeat merging where applicable, stable pagination, and bounded card/kanban payloads. macOS routes the existing IPC calls through Kernel in opt-in mode with safe legacy-reader fallbacks, while iOS calls the same operations through its generated Swift actor.
- Important and Tag pages now use the same bounded Go query infrastructure. Important preserves repeat-instance merging and update-time ordering. Tag queries preserve individual recurrence instances, tag/project/status filters, hidden-ancestor handling, stable pagination, and an independent full-query count that never depends on the resident page. Both macOS IPC and the native iOS actor expose these operations with legacy macOS fallback retained during the staged rollout.
- Project Status view now reads directly from Go with its own project-scoped stable-cursor query. The Kernel derives waiting state from future starts, ancestors, dependencies, and serial queues; applies card-type and status filters before pagination; optionally merges only waiting recurrence instances; and returns full five-status aggregates independently from resident card pages. macOS keeps the existing SQLite reader as a staged fallback, while iOS uses the same generated request and response models.
- Global Search now runs through the Go repository without hydrating the workspace. It preserves mixed project/kanban/card-note results, independent per-type cursors, lifecycle/project/status/importance filters, optional recurrence merging, generated-name metadata, navigability, and content previews. Long card queries use the SQLite trigram index; derived waiting state shares the same future-start, ancestor, dependency, and serial-order rules as project status. Electron retains the legacy reader fallback during staged rollout, and the same search contract is exposed to SwiftUI.
- Scoped hierarchy, kanban statistics, workspace counts, active-note existence, and permanent-deletion impact reads now run through Go. These reads remain target-bounded, include unloaded descendants where required, and preserve the legacy Electron reader only as a staged fallback.
- Data Management now reads archived/deleted projects, kanbans, cards, habits, and Tags directly from Go with a bounded globally sorted page, authoritative total, and exact off-page locate result. Parent-deletion context is cycle-safe and is resolved only for the bounded card page.
- Note/card reference target search, backlink reads, card-reference reads, exact target resolution, and card-reference mutations now share one Go implementation across macOS and iOS. Shared display, inbox, important, Tag-view, and page-filter app state also has a versioned Kernel patch path with synchronization outbox updates where appropriate.
- Card entity refresh, locate context, exact execution/blocker context, and batched execution-context reads now run in Go. They remain bounded to the requested ids and target branches, preserve cycle-safe ancestry, and load only predecessor/dependency records that can affect the requested card.
- Sync status, conflict pages, and conflict resolution now run in Go. Choosing the remote version strips only the conflicting paths from a pending local payload, preserves unrelated local edits, applies the selected remote paths transactionally, and returns the minimum entity-change scope. Legacy-note migration discovery and block-note rollback are also Kernel-owned; rollback deletes the block authority, restores preserved Markdown, and queues both synchronized changes in one transaction.
- Card reminder settings are now an independently versioned synchronized entity rather than device-local delivery rows. Both Electron and Go writers persist the complete configuration even when its start/due endpoint is absent, historical workspaces invalidate their completed baseline once when the compatibility table is introduced, remote apply rebuilds only the affected card's runtime reminder rows, and iOS reconciles only that card's local notifications without requesting authorization from background sync.
- Shared app-state settings now have a bounded Kernel read operation in addition to their synchronized patch path. iOS reads the authoritative workspace `schedule_settings`, edits ordinary-card and recurrence defaults in native Settings, and uses the same values when constructing new cards instead of maintaining device-only defaults.

`npm run dev` builds the desktop Kernel. Development and packaged builds both require the Kernel.

### Optional focus journal

A shared focus_record owns one optional plain-text journal. SQLite uses nullable
focus_records.journal TEXT, TypeScript uses journal?: string | null, Go uses
*string and Swift uses String?. Missing, null and blank input mean no entry.
The record id remains the stable identity for replay, assignment and deletion.
SQLite bootstrap copies the column. Baseline and incremental sync use the same
journal field and normal field revisions for conflicts. Assignment preserves
the log and there are no attachment references. Timer state and unsaved drafts
stay on the device. A countdown can complete without any journal interaction.

### Stopwatch and countdown accounting

The device-local SQLite app_state.focus JSON has an optional elapsedMs field
(number in TypeScript, *float64 in Go, Double? in Swift). Missing or null means
countdown. Zero or greater selects a stopwatch, holding accumulated active
milliseconds before the running interval anchored at startedAt. endsAt stays
an identity marker, never a stopwatch deadline. Timer state is excluded from
sync. Only saved records and their normal credits sync. Countdowns require
active milliseconds times three to reach the original durationMs. Stopwatches
have no minimum and no time cap. Paused time does not accrue.
