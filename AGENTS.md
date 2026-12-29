# Yishan Kanban Agent Guide

This file is the working contract for coding agents in this repository. Read it before changing code. Prefer the current implementation when this file and old chat history disagree, and ask only when a product decision would materially change behavior.

## Task intake and acceptance

- Unless the user explicitly specifies otherwise, implement and verify every feature change on both iOS and macOS. Treat this dual-platform scope as already confirmed.
- Before implementation, present macOS and iOS behavior side by side. Preserve intentional interaction differences and treat explicit user decisions as confirmed. Whenever you have concerns about a requested change or believe one platform should be excluded or behave differently from the agreed behavior, explain the concern and discuss it with the user before proceeding. Wait for the user's decision on the disputed point.
- Read the active Mac workspace directly in SQLite read-only mode for task intake and verification. Resolve the current workspace from workspaces.json each time. Respect ancestor visibility and distinguish generated instances from actionable development requests. Avoid screenshots for queue inspection. Never update live SQLite rows directly.
- Before starting task work, and whenever the user says “处理待办”, first check the 移山 project’s project inbox (收件箱) in 移山看板 for unresolved task cards. Match explicit requests to their cards. For “处理待办”, work from that queue. Skip completed cards and those already awaiting acceptance.
- After implementing and verifying a task, add the existing 进度 → 待验收 tag through the normal application or version-checked Kernel mutation path. Create the child tag under 进度 if absent. Recheck identity, version and eligibility before writing. Preserve titles, other tags and completion state. Verify the tag assignment by reading SQLite again. Skip tasks already carrying this tag or the legacy 待验收 title prefix. If the kanban is inaccessible or the update fails, report this explicitly.

## iOS task workflow

Read iOS tasks directly from the active workspace SQLite database in read-only mode. For tag updates, use the version-checked Kernel card patch so sync and change events are recorded. Verify by reading the database again.

For iOS work, including “处理待办” in an iOS session, use the active Mac workspace’s 移山 → IOS kanban as the first queue instead of 收件箱. Check it before each session and prioritize unfinished tasks over the general parity backlog. Respect inherited visibility and skip tasks already awaiting acceptance. Apply the acceptance rules above, rechecking the task identity and current title before editing. Leave unverified or blocked items unchanged.

## Protected iOS interaction differences

- The user's explicit names, terminology and interaction instructions take precedence over Mac defaults. Preserve them across iOS ports, merges and refactors until the user revises them. Use Mac defaults only where the user has left the choice open. Treat intentional differences as expected behavior in parity reviews and regression tests.
- Mandatory mobile rule. All transient in-app notices, including validation, undo and redo messages, must float above the bottom of the content in an overlay. Never use a safe-area inset, list row, stack child or temporary layout padding to display them. Showing, replacing and dismissing a notice must leave page height, scroll position, navigation and controls unchanged. Keep actions reachable and touches outside the notice available to the underlying page.
- Match Mac default project and status filters on first use and reset. No explicit project selection follows the visible scope. System inbox and Important default to waiting and in progress. Project kanbans also include Someday. Schedule excludes paused by default, Calendar and Tags include all ordinary statuses, and Overdue always queries only waiting and in progress.

- Reserve separate vertical space for the iOS focus timer below the page title or header controls and above the content. Keep the full project title visible during running and paused sessions, wrapping long titles in the existing header.
- On the compact iOS project page, route horizontal swipes by their starting position. The upper half changes projects. The lower half changes visible kanbans, scrolls to the adjacent kanban in Notes, or selects the adjacent tag combination in a tag view. Keep switcher scrolling, vertical card browsing, and long-press actions independent. Never wrap at either end.

Carry over Mac capabilities, shared Go Kernel rules, schema, limits and sync semantics. Preserve the following user-approved mobile choices across ports and refactors. Reuse the corresponding Mac icon assets for shared actions. If a future change conflicts with these choices, preserve them and ask before changing the interaction.

- Keep the last More destination in the bottom bar. Tap from another page to return, then tap again to change the pinned destination. More mirrors the Mac sidebar. The iOS quick sidebar mirrors the Mac bottom bar. Align its tools above the vertically draggable trigger and lock its horizontal position.
- Keep one compact page header with consistent typography and persistent view switching. Use the same bold title2 primary text for Today, Important, Inbox and full project names. Keep secondary detail titles inline. Avoid duplicate title strips and redundant floating menus.
- Preserve the six swipeable Settings pages, synchronized tab selection, sidebar position reset, version and build number. Keep centered empty-kanban note creation and drop targets, per-kanban note and directory creation, and batch note creation in both header and kanban menus.
- Keep ordinary cards uncluttered. Use touch menus and detail actions instead of desktop hover action rows. Return in a task title moves focus to its body in creation and editing.
- On iOS show the importance flag on the list only when set. Tap an ordinary task, generated instance or recurrence rule to expand one inline action row. Rules offer content, tags, deletion and More without task-only actions. Keep view management visible beside the scrolling project views. Keep More last and slide task details in from the right at full screen. Save ordinary detail edits against the displayed revision and require explicit confirmation for recurrence changes. Swipe right in task details to return through the same save and confirmation path as Back. Keep horizontal page gestures independent.
- Keep the wide inbox layout, Today-style header, centered primary add button and batch entry under More. Center the add-note action where offered.
- Present notes full screen. Keep a dedicated edge-to-edge note canvas with the editor filling the remaining height. Keep the editor mounted behind Note information. Never embed the editor in the card properties form. Autosave without a manual Save button. Show the formatting toolbar only during editing and hide it on blur.
- Keep focus controls on Today tasks and off recommendations. Both platforms use Quick Focus settings without duplicating the settings section in card menus. Show the specific active card title during focus.
- Run the Swift feature tests, iOS interaction guards, icon checks and rich editor tests after changes to these flows. Keep the difference inventory in docs/architecture/ios-mac-parity.md current. Verify device-only behavior separately.

## Kanban and card parity checks

- Keep iOS child status choices local per workspace and parent. Preserve an empty selection. For hierarchical task lists request independentChildren so child disclosure counts cover all live statuses of the requested types. Omission retains the existing query-filtered count. Never persist a temporary search reveal as a filter change.
- Use versioned Kernel writes for kanban moves and execution modes. Include both direct and card-level focus credits in the kanban total. Apply a linked completion undo/redo for ordinary unbound parent and child tasks in one version-checked transaction. On workspace changes, detach the previous history file before clearing the in-memory stacks. Keep up to 100 steps in device-local protected storage scoped to the workspace path and identity. Keep history in memory only when privacy protection is configured or pending. A conflict stops multi-step replay. Validate note document revisions, children and bindings as well as card versions before reversing a batch. Never undo creation of a project or tag that has acquired dependent data.
- Chinese calendar headers and month cells use the local civil date for lunar labels, including leap months. Keep other locales on the normal calendar.
- Markdown transfer uses the shared parser and stable block conversion. Resolve local images strictly within selected files and reject missing assets, invalid UTF-8 and symlinks. Submit imported block documents with new note identities in one Kernel transaction. Validate attachment hashes on export. Keep system paste literal and explicit Markdown insertion undoable in the editor.

## Product

Yishan Kanban (`移山看板`) is a macOS-first Electron task manager built around projects, kanbans, hierarchical cards, schedules, recurrence, focus timers, statistics, and Markdown notes.

The application remains task-first. Notes are a distinct card type with Markdown content and deliberately limited task behavior.

In English UI copy, use **kanban**, not **board**, except for internal code identifiers and technical documentation where `Board` is the established type name.

## Stack and boundaries

- Electron + electron-vite + React 19 + TypeScript.
- SQLite persistence lives in the Electron main process.
- Renderer code must use the typed `window.api` bridge; Node integration is not available in the renderer.
- Shared types, defaults, normalizers, and utilities live under `src/shared`.
- New platform-neutral business use cases and persistence/runtime ports live under `src/application`. They must not import React, Electron, renderer/main modules, DOM APIs, or browser storage.
- Main-process storage and IPC live under `src/main`.
- UI features live under `src/renderer/src/features`; domain calculations live under `domain`, state-changing workflows under `operations`, and application coordination in `App.tsx`.
- Renderer access to workspace persistence goes through the adapter under `src/renderer/src/platform`; do not add direct `window.api` workspace calls to business, domain, or feature code.
- The production note editor is the block editor. Every note uses a versioned `blocks_v1` document with stable block ids as its authority. `BoardCard.content` is only the generated Markdown projection used by search, export, and compact card surfaces; it is never an editable source or fallback document.

## macOS and iOS compatibility

The current release ships macOS only. Develop iOS on the current Mac mainline and keep distribution separate. Use a single source tree for `kernel/internal/workspace`, `kernel/internal/dispatch`, migrations and contracts. Bring iOS changes from older worktrees into the current tree by feature. Preserve newer mainline rules and the original worktree until the port is verified.

- Implement shared operations once in the Go dispatcher. Keep HTTP and gomobile adapters focused on transport, session management and platform capabilities. Declare HTTP operations in `x-operations` and embedded-only calls in `x-embedded-operations` in the same schema. Use generated `KernelOperation` cases from Swift. Build the Mac executable and iOS framework from the same checkout.
- During a merge, check both callers and persisted results on disposable workspaces. Measure dispatch coverage, tested business workflows and native UI coverage separately.

1. For every new shared field, define its meaning, default when absent, and representation in SQLite, TypeScript, Go Kernel, and Swift where applicable. Regenerate affected contracts from their source.
2. For every business rule change, compare the macOS production path with Go Kernel and update affected implementations together. Verify equivalent outcomes for the same inputs, especially recurrence generation, habit dates, focus accounting, and note-task bindings.
3. Classify new persisted data as device-local or shared. Keep local paths and window state on the device. For shared data, define stable identifiers, S3 bootstrap and incremental sync behavior, conflict handling, deletion, and attachment recovery.
4. Preserve unknown fields and unsupported note content through reads, edits, saves, and sync. If lossless editing is impossible, block the unsafe write. Test that editing adjacent text preserves block IDs, metadata, inline images, and attachment references.
5. Before the first public Mac release, target one current schema and sync format across Mac and iOS. Unreleased builds need no ongoing compatibility support. Update all active consumers and fixtures together. Consolidate development migrations where safe. Preserve existing workspaces, attachments, and remote data through a verified one-time conversion when needed. Never silently reset them. At first release, record the supported baseline for future migration tests.
6. Isolate Mac-specific APIs, shortcuts, menus, and window behavior behind platform adapters. Keep shared business rules independent of desktop UI and runtime APIs.
7. Core changes must pass relevant cross-platform checks before release. Run `npm run check:kernel-contracts` and `npm run test:kernel:compat`, plus `npm run test:kernel:swift` for Swift contract changes and `npm run check:ios:note-recovery` for note editor or bootstrap changes. Add regression tests for affected Mac → Kernel → Mac round trips using disposable workspaces. Report any checks that could not run.

- New iOS workspaces start offline. Generate their SQL from the current Mac schema with node scripts/generate-ios-workspace.cjs after compiling contract tests. Validate creation, reopening and cross-device edits with isolated fixtures. Never run the simulator smoke flow against a personal workspace.

## Data safety

- Mac purchase and restore callbacks only trigger verification. Grant new Pro access and finish successful transactions only after matching verified StoreKit 2 entitlements are saved atomically. Keep cached access on offline checks and verification errors. A verified revocation removes access without deleting workspace data. Keep packaged Electron fuses and ASAR integrity checks enabled.

- Mac and iPhone Pro are separate non-consumables. In mainland China, Mac is CNY 168 (128 launch), iPhone CNY 98 (68 launch). See build/storefronts.json for each platform's 30-day launch plan. Use localized StoreKit prices. Optional consumable tips must be below the current unlock price and never confer entitlements.
- Free limits are two workspace references per device, three projects and three active habits per workspace, five user kanbans per project across tasks and notes. Archived projects and kanbans count. Deleted items, fixed inboxes and archived or ended habits do not. Cards and notes are unlimited. Keep over-limit data accessible. Only replace the current reference on a confirmed full-capacity import, preserving the other reference and original files. Sync and new private protection require platform Pro. Keep unlock, recovery, removal and local export available after downgrade.

- The product has no user-managed workspace snapshots. Keep workspace backup import/export, migration backups, per-note history, and S3 device provisioning independent.

- Keep display, board layout, theme, shortcuts, navigation, recent references, and note folds local to the device. Share the entire unfinished focus queue as one atomic app_state focus value and completed focus records through configured cloud sync. Preserve session identity on pause, resume and handoff. Keep UI visibility and drafts local. Share approved business preferences. Keep the Mac and Kernel preference allowlists aligned across incremental writes, pulls, checkpoints, and S3 bootstrap copies. Never strip settings from a live database or a user backup.
- Apply remote changes atomically per entity. A rejected change must leave its previous document, indexes, and references intact.
- New recurrence instances use the same rule id and trigger slot on Mac and Kernel. Preserve floating local times and normalize explicit offsets to UTC. Never rename existing instances.
- Key habit check-ins by habit id and calendar date. Write the entity and its outgoing sync operation in one transaction. Retry check-ins whose habit has not arrived.
- Habit edits and undo/redo validate the displayed value, note and effective daily target in the write transaction. An already applied command may replay its receipt. An outdated edit must not replace another device's correction.
- Batch task creation is undoable per committed chunk. Guard every task version and reject the whole undo if a later child or task binding would be affected. Redo restores the original identities and ordering.
- Habit check-ins are limited to scheduled local dates through today. Preserve previously stored future entries. Schema V6 keeps the original numeric target in nullable `habit_checkins.target_at_checkin` (`targetAtCheckin`), shared with the dated entry. Do not infer missing historical targets or recompute existing completion on a plan edit.
- Clamp the statistics cutoff to today and intersect the selected window with the plan dates. Streaks and rolling 30-day rates are independent of that window. Keep Mac habit order and status filtering local to the workspace and device.
- Give each focus credit its own sync operation. Never merge additive deltas as replacement fields. Replaying an operation must not increase the total twice.
- Preserve baseRevision and entityVersion from incoming change packs through the Swift bridge and SQLite inbox. Baselines and patches must use identical field paths for conflict detection. Record field revisions on acknowledgement and remote apply. Explicit resolution applies only the selected fields.
- Queue a new note card before its document and blocks. Preserve the original queue position when merging edits into a pending creation. Sync generated task origins independently of hierarchy.
- Discover image references in nested note blocks as well as card content. Verify attachment hashes before accepting downloaded bytes and cover adjacent edits and deleted blocks in multi-device tests.

- Workspaces are user-selected SQLite files and may live at arbitrary paths.
- Opening a workspace must use it in place; never silently copy or relocate it.
- Removing a workspace removes only the app's reference. It must not delete the database file.
- Workspace switches drain submitted writes and reset renderer write-version caches. Late read/write responses from the previous workspace must not repopulate those caches.
- A missing or inaccessible workspace must still be removable from the app.
- Do not expose raw IPC, SQLite, stack-trace, or system error wording to users. Translate failures into direct, actionable language.
- Preserve compatibility with publicly released formats once they exist. Update types, schema/migrations, readers, writers, and normalizers together.
- Never assume an existing workspace has newly introduced fields.

## Current card model

- In SQLite v4, `workspace_items` owns identity, hierarchy, lifecycle, metadata versions and indexed task fields. Each item has one payload in `task_cards`, `notes` or `directories`. The writable `cards` view is the mixed-list and sync compatibility interface. Use `RETURNING` to check conditional writes through that view because SQLite reports zero affected rows for INSTEAD OF triggers. Note projections update the note cache and modification time without advancing the metadata version. Keep the shared migration SQL and offline iOS schema generated from the Mac migration source.

The authoritative model is `cardType: task | note | directory | recurrence_rule`. Legacy `kind`, `contentMode`, `isDirectory`, `repeatEnabled`, `noteArchivedAt`, and combined `status` fields remain mirrored during the compatibility migration and must not diverge from the authoritative fields.

- Notes use block documents with generated Markdown/plain-text projections and shared execution/lifecycle statuses. They may be marked important, but have no schedule, overdue state, recurrence, focus/pomodoro, or task statistics.
- Notes may be roots or children of directories/notes; ordinary tasks cannot parent notes, and notes cannot parent ordinary tasks.
- Directories may contain directories, tasks, notes, and recurrence rules. Directories do not contribute their own time, importance, focus, or statistics.
- A recurrence rule is a non-executable generator. Only its generated task instances may be children; instances cannot be manually added or independently dragged away from their rule.
- `generatedByRuleId` records generation ownership separately from visual hierarchy.

## Status, hierarchy, and recurrence invariants

- Run repeat maintenance in the main process while the application is open, including with the window hidden. Page through rule ids and commit each rule independently. Limit newly created occurrences per batch, never the age of an eligible rule.
- On clock rollback, retain the first floating minute/hour slot and encode the second pass in UTC on Mac and Kernel. Yield between durable backfill slices and recheck the rule before continuing.
- Recurrence checkpoints are device-local, transactional app state. Resume only from verified elapsed slots with the same schedule and time zone. Missing checkpoints rebuild from persisted instances.
- Minute and hour intervals follow elapsed time. Calendar units follow local dates. Reject impossible schedules and stop any search that cannot advance. Expiration pauses an instance without deleting it.
- Resolve daily, weekly and monthly wall times like Mac Date. Choose the earlier pass of a repeated clock time and move through a gap by its actual duration. End a date-limited rule at the last real instant of the selected local date. Include earlier triggers whose deadline enters the visible calendar day and exclude generated slots.

- Execution statuses are `staged`, `in_progress`, `done`, and `paused`. Legacy `abandoned` is displayed and migrated as `paused`.
- Lifecycle statuses are `normal`, `archived`, and `deleted`; lifecycle changes preserve execution status. Card-level `archived` is retained only for backward compatibility with existing workspaces and is not a user action.
- Cards cannot be archived directly. Historical archived cards and deleted cards never enter ordinary views; they remain available only in data management for restoration or permanent deletion.
- Only projects and kanbans can be archived. Archiving one gives its descendants an inherited effective archive state without overwriting their own lifecycle or execution state. Restoring the parent reveals only descendants whose own lifecycle is normal; independently archived or deleted kanbans and legacy archived/deleted cards stay that way. Recurrence resumes only for kanbans that become effectively active.
- Completing any parent card hides and disables its descendants without overwriting their execution states. Reopening it reveals them again. Paused, Someday, and future-start ancestors keep descendants visible but waiting; restoring the ancestor automatically removes only that inherited restriction.
- Parent completion confirmations and last-child checks use target-scoped recursive SQLite summaries. They must include unloaded descendants without hydrating the branch or scanning unrelated resident cards.
- The shared card field `repeatPolicy` is one nullable JSON string in TypeScript, Go and Swift, stored in SQLite `workspace_items.repeat_policy` through the writable `cards` view from schema V5. Its optional keys are `date` (inclusive local YYYY-MM-DD) and `count` (1–10000 scheduled slots from the current anchor). Null defaults to unlimited. Always backfill every eligible missing occurrence, ignoring legacy `missed` settings. Keep it atomic in card sync, conflict handling, checkpoints and bootstrap. It follows the card identity and deletion, has no attachments, and never removes existing tasks.
- Pausing a recurrence rule stops new generation and leaves generated instances unchanged.
- Completing a recurrence rule stops generation and hides/disables its instances. Completed instances remain in historical statistics; unfinished instances do not count. Reopening the rule restores unfinished instances with their preserved statuses and does not backfill the closed period.
- Deleting a directory/rule applies an inherited effective lifecycle to descendants. Child lifecycle values are not overwritten, so restoration is lossless; permanently deleting a rule also deletes its generated instances.
- Deleted recurring instances do not block recurrence order. The first subsequent unfinished instance can become in progress.
- Recurring-parent child display defaults to excluding waiting cards.
- Minute recurrence: first trigger is the nearest valid time after enabling; do not backfill missed pre-enable trigger points.
- Minute recurrence start offset is seconds after trigger (default `0`); due offset is seconds after start (default `60`).
- Hour recurrence default start minute is configurable from `0` to `59`.
- Day/week/month recurrence defaults to the trigger date at the configured default time (currently 08:00).
- Pausing recurrence preserves recurrence identity. Do not implement pause by disabling recurrence.
- Generated recurrence children cannot be manually added or dragged as ordinary cards.
- Generated recurrence children use a compact double-arrow recurrence icon in the add-subcard action slot; its size and visual weight match the previous compact badge. Do not show a separate “Repeat” text badge in the title area.
- Hovering or clicking a generated recurrence child's recurrence icon shows its recurrence details: the generated-child explanation, the full project/kanban/rule-card path, and the triggering instance time. Clicking pins the same popover until it is dismissed.
- Parent cards are expanded by default. Any parent showing more than five filtered children uses an internal scroll area sized to the first five children.
- Be cycle-safe whenever traversing parents or descendants.

## Views and navigation

- Today opens with up to six smart suggestions. Exclude tasks already on Today and active skips before applying limits. Keep daily positions stable when refilling, allow newly urgent important work to enter, and rotate on request. Recommendation history stays local to the workspace and must not enter shared preferences.
- Skipping once reserves a random position from 6 through 30 among subsequent smart suggestions. Count new replacements and rotations, excluding unchanged cards and simple refreshes. Recheck eligibility before showing a deferred card.

- Project focus limits the candidates in page project filters. Check only explicit page selections. Clearing them queries the full visible focus scope without changing focus. Keep focused and ordinary selections separate per page.

- Projects, view selection, pin state, filters, and page focus are persistent and should survive refresh/restart.
- The system inbox and project inboxes are mutually exclusive. The system inbox contains cards with neither a project nor a kanban and is shown on the sidebar Inbox page. Every project separately owns one fixed project inbox kanban for cards that belong to that project but have no ordinary kanban. A project inbox appears first when visible and cannot be renamed, reordered, moved, archived, or deleted. Its project-level visibility setting hides only the kanban surface; it does not move or delete its cards.
- The card action assignment icon appears only in inboxes: in the system inbox it is labeled “Assign project” and selects a project plus kanban; in a project inbox it is labeled “Assign kanban” and selects an ordinary kanban in that project. Other views do not show this shortcut icon.
- In both system and project inbox card action rows, the assignment icon sits immediately to the right of the delete icon.
- Task view can show task, directory-style, and unarchived note cards. Newly created projects start in Task view with only Task view pinned. Preserve existing projects' saved pins and legacy defaults. View management allows pinning Task, Status, Notes and custom tag views. Keep at least one built-in view pinned.
- Cards added from a project status view or tag view are stored in that project's inbox kanban, then initialized with the selected status or tag dimensions. `waiting` remains a derived state and cannot be assigned directly.
- A tag view may optionally map each displayed tag combination to an execution status. The mapping is event-driven: apply it only when a drag in that exact tag view actually changes the card's tag combination. Do not reconcile existing mismatches on load, refresh, view entry, mapping edits, or background work. An unmapped target changes tags only.
- Status view reads the selected project's active cards through its own stable-cursor SQLite query. It must not depend on cards previously hydrated by Task view or on virtual status-kanban ids to trigger real-kanban pagination.
- Tag views always show individual recurring cards and do not expose a hide/merge-repeat setting.
- New tag views select every ordinary card-status filter by default; deleted cards remain excluded.
- Notes view fills the project content region and uses a left kanban/note outline plus a right block editor.
- The notes outline can be resized from its right edge. Remember the preferred width per project on this device, independently of temporary window constraints.
- Restore each project's selected kanban, directory or note, outline scroll and reading position on return and reload. Keep navigation local to the device.
- Note editing popups, including Recent notes, offer an “Open in Notes view” action that saves pending edits before locating the note in its owning project's Notes view.
- Notes view can create and manage kanbans. Its kanban menu reuses the main kanban management component but hides execution mode.
- Deferred note kanbans must remain visible while their first card page loads, even when empty-container filtering is enabled. Show loading state and persisted counts instead of presenting unloaded kanban shells as genuinely empty.
- Notes view supports dragging notes to reorder siblings, reparent them under another note or kanban, and move them between kanbans. Kanbans can be reordered but cannot become children.
- When Notes view hides empty kanbans and directories, a newly created/renamed empty kanban and the currently selected empty directory receive a temporary visibility exemption. Resume the saved filter after editing finishes or selection leaves; never force the filter off merely to create content.
- “Locate in project” is temporary and user-controlled. It may reveal filtered ancestors/statuses without modifying saved filters.
- Locating a note from search temporarily switches to the owning project's Notes view and selects the note there. When locating ends, the user may either return to the prior location—including its project/view/filter state and an originating search session—or remain in the located project's Notes view. Locating other active cards continues to use the main project view; temporary reveal filters are never persisted.
- Locating an archived or deleted search result opens its exact row in Data Management without restoring it. If the lifecycle is inherited, locate the nearest archived/deleted ancestor that owns the effective state. The user can return to the complete prior location, including the originating search session.
- Switching projects, kanbans, cards, views, pages, or tags is navigation, not a data mutation. Do not add these actions to undo history or show completion banners.
- Clicking blank canvas space may clear the current card/kanban selection. Clicking project tabs, navigation, filters, toolbars, or other controls must not clear it.
- Persist current focus target by page. Keyboard arrows navigate visible cards/hierarchy without changing filters.

## Important interaction rules

- `Command+N`: add a sibling immediately above the selected card.
- `Command+Shift+N`: add a child to the selected card, respecting hierarchy constraints.
- `Command+E`: edit selected card content and remain user-configurable in settings.
- When an action is disallowed, use the bottom in-app notice for important feedback.
- Routine success notices and navigation notices are disabled. Keep critical validation and failure notices.
- Menus toggle closed when their trigger is clicked again. Avoid close-then-reopen event races.
- Popovers and menus must render above sidebars, kanbans, and clipped containers. Prefer the existing document-body portal patterns.
- Hover tooltips use a 1.2-second delay.
- Date/time pickers toggle closed when their trigger is clicked again.
- Validate start/due ordering on focus loss. Do not silently rewrite either value; invalid values must block closing until corrected.
- After a card status selector changes a status that current filters would hide, keep the card visible briefly in its original surface with the new status shown, then let normal filtering remove it. Persist the status immediately; the feedback delay is visual only.
- Execution-check loading and retry affordances on ordinary cards must not change card height. Kanban visibility changes must not reset the viewport scroll position; navigation and explicit layout preference changes may reset it.
- Pagination preserves per-card execution classifications. Revalidation keeps the prior filter classification while execution controls are disabled; never temporarily reveal previously filtered cards merely because a check is pending. Initial unresolved ordinary cards use a static placeholder, and failures retain an accessible retry control.
- Clicking the status selector of a waiting card lists every active blocker in a compact message and offers both “Start now” and “Complete anyway”. “Start now” changes future start times on the card/ancestor chain to one minute before the current time so minute-precision comparisons cannot leave the card waiting, and moves affected nodes to the front of their sequential sibling queues, applying both when needed, then explains the result in the bottom important notice. “Complete anyway” changes only the card status; it does not clear start times, reorder cards, or alter dependency states.
- Waiting task cards use a compact yellow hourglass action icon. Hovering shows and clicking pins a detail popover that identifies the waiting state and lists every current blocker without omission, including sequential parent/kanban execution, unfinished dependencies, and future start times when applicable.

## Date and schedule display

- If no start time exists, show due time.
- Before a configured start, show start time; after start, show due time.
- Distinguish not-started, started, and overdue using semantic colors and tooltip text; do not prepend time icons.
- For today, show only hour/minute. For other dates in the current year, show date only. For a different year, include the two-digit year.
- Calendar today/week layouts display the time scale on the left, following the Google Calendar convention.
- The planning page exposes Calendar, Schedule, and Overdue. Schedule is a progressively paged date-grouped list: each section has a date/weekday header and each row preserves the complete available time range and kanban color while embedding the ordinary card content, tags, and action controls. The embedded card is visually flat and shares the row background with the time area in normal, hover, and selected states; do not add a separate card surface, border, or shadow. Because the full time range is already shown at the left, the embedded card's time action is icon-only while remaining clickable for editing. It follows the other action icons' visibility behavior: hidden normally and revealed on card hover or keyboard focus, even when a time is already configured.
- Calendar Today supports creation from both the left time axis and empty areas of the 30-minute grid. Hover or keyboard focus shows a plus in the grid. Both controls use the slot start time. Cards retain click and drag priority, and the axis works even for fully occupied slots. Across calendar views, default to the system inbox without an explicit project selection, including under project focus or privacy lock. With one selected project, default to its inbox. With multiple selections, require choosing one of those projects before submission. Offer only destinations within the explicit filter and preserve the filter on creation.
- Calendar cards are dedicated lightweight event summaries in Today, Week, and Month. Every card uses the same two-line layout: title on the first line and fixed start-time/due-time slots on the second line. If either endpoint is absent, its slot remains visually empty so alignment is preserved. Never render a status selector, card content, tags, recurrence badges, or action icons on the calendar surface.
- Clicking a Calendar event summary opens the same full card presentation used on ordinary card surfaces in a floating popover; this applies consistently to Today, Week, and Month.
- Same-day cards with both endpoints use their real start-to-due duration as timeline height, subject to a minimum readable height. Cards with only a start or only a due time use a compact fixed-height point event and label the available endpoint explicitly. Cards without either endpoint do not enter Calendar.
- Cards whose start and due times cross a date boundary appear once at the due date and exact due-time grid position. They do not use a multi-day strip or span intermediate date cells. Same-day ranges continue to show both endpoints and truthful duration height.
- Today and Week calculate overlap lanes from each date column's actual rendered width. Simultaneous or intersecting entries split horizontally when each lane can retain a useful title/time width; narrow columns reduce the lane count and overflow entries remain discoverable. Duration height remains truthful. The time axis remains available for Today creation, and only the timeline's outer scrollbar is used.

## Focus timer

- Start new focus sessions from task cards or global focus. Project and kanban headers display read-only totals. Preserve historical records, existing session controls and end-of-session assignment.

- After a successful task completion, automatically settle only its own running, paused or untimed focus session. Report the outcome in the completion notice. Preserve the one-minute threshold for timed sessions and leave other sessions untouched.
- Timer authority belongs in the Electron main process.
- The status bar, Dock icon, and in-app banner are display outputs of the same timer state.
- Status-bar progress display defaults on and is configurable. Dock, status-bar, and in-app banner controls belong together at the bottom of Display settings.
- Preserve completed focus records even when below a display threshold. Display decimal pomodoro values to one decimal place, with values below `0.1` shown as `0`.

## Visual system

- Respect the active user theme. For themes with a clear hue, controls, hover, and selection should use that hue family with different depth/foreground/background values.
- Use the brand color only when the active theme is effectively neutral/achromatic.
- Preserve independent semantic colors: danger/error red, warning colors, and neutral/disabled gray.
- Default-theme card selection uses the established filled highlight. Other themes use the established left selection stripe. Kanban selection uses its themed hover-style outline/accent treatment.
- Do not mix brand hover colors with theme-colored selected states.
- Dialogs, menus, pickers, and popovers must follow the selected theme, including Apple glass.
- Filter-bar typography is globally consistent.
- Avoid adding icons to text-only status or menu items where the existing product rule removed them.
- Localized language names are self-identifying: `English` stays English and `简体中文` stays Chinese regardless of current locale.

## Notes editor

- In Mac Notes view, a directory or project kanban opens an editable home with a collapsed child outline. Use the shared block editor and allocate its backing note in the first document transaction only. Reserved shared ids are `ys-home-v1:directory:<id>` (child of the directory) and `ys-home-v1:kanban:<id>` (kanban root). These are internal document identities for sync, history, search, task origins and references. Keep them out of normal outline/card pages, counts and recent notes. Navigate to the owner and preserve independent document revisions. Owner moves, inherited lifecycle and permanent deletion include the home.
- Click the block handle to select a whole block, Shift-click for a sibling range, and Command-click to toggle individual siblings. Right-click opens the block menu. List handles select the entire item with its children.

- The block editor is dynamically imported so normal task workflows do not pay its startup cost. Persist the block document, its Markdown/plain-text projections, the block lookup index, and outgoing entity references in one SQLite transaction.
- Block references target stable ids, not text offsets. Notes and task cards may reference a note, a specific note block, or a card. Missing targets remain representable so the UI can show a broken-reference state instead of deleting user content.
- Task-card references are stored in the entity-reference relation, not encoded into the task's plain-text `content`. Keep only the persisted reference count on ordinary card rows; load reference details on demand so kanban pagination never creates a per-card reference query.
- Tasks generated from note task items expose a compact persistent source-note marker. Card page queries resolve its note/block origin in one indexed batch, and clicking it opens Notes view at the exact stable source block.
- Only a note save stages nonblank eligible todos, including idle, periodic, blur, switch and close saves. Commit tasks, bindings and document atomically. Enter and caret movement alone never create tasks. Only ordinary notes form virtual parent groups. Home tasks render directly under their directory or kanban. Finish IME composition first. Nested items use the nearest bound ancestor before falling back to the directory or kanban. Preserve manual task placement on text edits.
- The existing shared task-list block property `bindingState` in document and sync JSON defaults to `active`. Preserve `manual` for links to existing tasks (never delete their targets), `detached` for explicit unlinking and `deleted` for removed targets. The latter two require explicit relinking. Mac and Kernel preserve these values and other clients must round-trip them unchanged.
- Split half-width `|` or full-width `｜` into task title/content; without a separator, use the first ten Unicode characters as the title and the full text as content. Create the task beneath the nearest directory in the owning note's ancestor chain, or at the owning kanban root when no directory exists. The task-list text, task title/content, binding, and completion state stay synchronized in both directions; this binding remains a descriptive `task_binding` reference rather than structural task hierarchy.
- Confirmed todo removal detaches the block before soft-deleting its generated task in the same transaction. Missing or already deleted tasks need no further action. Conflicts and write failures roll back both sides. Only the exact ordinary task generated from that note and stable block id may be deleted with it. Manual bindings, stale references and self-references are detached without deleting their targets.
- Do not force `.milkdown-toolbar` into document flow; it is the floating selection toolbar. The persistent toolbar is `.milkdown-top-bar`.
- Save the block document after a short typing pause and flush on focus loss, note switch, or unmount. Window close is a save-before-close handshake: the main process delays closure, editors synchronously flush final drafts, the renderer waits for all submitted incremental writes, and only then acknowledges closure. Keep `beforeunload` as a fallback; ordinary typing must remain asynchronous.
- Failed saves must not acknowledge a successful close. A close timeout offers return/wait/explicit force-close instead of silently discarding drafts; acknowledgements from cancelled close attempts are ignored.
- Ordinary card title/content inputs also submit their current drafts in the close handshake without relying on blur. Failed writes are tracked by entity and field: successful retries clear only the fields actually saved, regardless of how fields are grouped into patches.
- Clicking unused space below the block document moves the caret to the end of the last real block. It must not select ProseMirror's synthetic top-level trailing paragraph, but an existing empty nested block such as a blank list item remains a valid caret target.
- Note images are copied into the active workspace's `assets/images` directory, deduplicated by content hash, and referenced through `yishankanban-attachment://image/...` URLs in Markdown. Keep the protocol resolver filename-whitelisted; never persist blob URLs or arbitrary local paths.
- Selecting Markdown text exposes a “Convert to task cards” action. It converts only the current selection, accepts `Title | Details` with either half-width `|` or full-width `｜`, keeps the original note unchanged, and uses a compact popover to choose a project, kanban, and optional valid task/directory parent. Remember the last successfully used project and kanban.
- Note image width presets use the image node's persisted ratio as a content-width fraction (25%, 50%, 75%, or 100%). Image captions are not shown. List folding must not change document content; persist stable folded block ids in the lightweight `note_block_folds` app-state record.
- Theme the block editor through its CSS variables and narrowly scoped `.note-block-editor` selectors. Do not use broad global button/list resets.
- References navigate through a narrow SQLite target lookup so unloaded targets remain reachable. A block reference opens its owning note, scrolls the exact stable block id into view, and briefly highlights it; missing targets remain visible as unavailable references instead of being silently removed.
- Inline references and card reference chips show a theme-aware preview after the standard 1.2-second hover delay. Backlinks are navigable and refresh after local reference mutations without polling or scanning the workspace.
- Hovering a block exposes a compact block menu. Copying a block reference writes the stable block-id Markdown reference to the clipboard; pasting that exact reference into the block editor recreates a navigable reference node. Duplicating a block must mint new block ids, while deleting it removes only that block.
- The block-menu handle is also the drag handle. Same-parent block reordering moves the existing ProseMirror node so its stable block id and inbound references survive; show a themed before/after insertion line and reject structurally invalid cross-parent drops.
- The reference picker offers inline Reference and block Embed modes inside the block editor. Embeds store only target identity and resolve their latest SQLite projection on render, local reference changes, and window focus; they remain clickable source links and show an unavailable state without deleting the reference.
- Newly created empty notes initialize a `blocks_v1` document and first paragraph in the same SQLite transaction as the card, so they open directly in the block editor. A note without a valid block document is invalid data and must surface a direct load failure; do not fall back to `BoardCard.content`.
- Markdown projections use `yishankanban-ref://` for inline references and `yishankanban-embed://` for standalone embeds. Import restores only those schemes into reference nodes, decodes target ids defensively, escapes labels/attributes, and leaves ordinary Markdown links untouched.
- Block documents sync as the independent `note_document` entity after their owning card. Applying a remote document and rebuilding its block/search/reference projections is one SQLite transaction. Concurrent local and remote document fields create an explicit sync conflict; never silently resolve one by overwriting the other.

## Performance

### Mandatory interaction coverage on Mac and iOS

- For every affected interaction on each platform, test normal operation, failure, another user action while pending or failed, and recovery in the same session. Check feedback, command counts, persisted state, and removal of stale errors. Exercise a second failure before recovery where retry is supported. Record inapplicable cases and separate real UI input, simulated service responses, and device tests. Follow the recovery matrix in TESTING.md and docs/qa.md.

- Treat interaction latency, correctness and rollback as acceptance criteria. Run the affected checks in TESTING.md while developing. Run `npm run test:performance` for changes to shared queries, scheduling, high-frequency interactions, or before signing off performance work. Use the same checkout for both clients. Inspect the QA report and raw timings. Missing samples, skipped coverage, blocked checks and simulator-only results must be disclosed. Never classify a functional pass as a measured latency pass.
- For interaction changes, verify the transition as well as the final state. Follow the interaction stability matrix in TESTING.md on both platforms. Sample unaffected rows, loading and empty states, focus, expansion, scroll position and operation counts through settlement and rollback. Include delayed work and consecutive input. Report model observations separately from rendered frames and physical-device measurements.
- P0. Measure input to first response separately from filtered removal, durable mutation, queue, IPC/bridge and reload. Use monotonic clocks. Keep traces device-local and bounded, use static operation names only and never include IDs, titles, bodies, filters, file paths or credentials. Diagnostic Go traces use isolated fixtures only.
- P1. Maintain tests for create, edit, delete, status, reopen, move, hierarchy, project/filter changes, notes and typing, search, calendar, statistics, Today and platform-specific feedback. Exercise both the successful and cancelled/rejected paths. Add a failing regression case before fixing a newly identified performance defect. Preserve the measured workload and report sample counts and tail latencies. See TESTING.md for targets.
- P2. Keep all ten constraints backed by behavioral tests in `scripts/interaction-checks.mjs`. Update the corresponding tests and coverage mapping together. Do not raise a budget, drop a case or retry away a regression to obtain a pass.
- P3. Run the million-row query and statistics matrix plus mixed replica writes, recurrence backfill and interrupted sync. Exercise Mac and iOS with both idle and busy phases. A status check with zero generated occurrences is not evidence of concurrent backfill. Use disposable fixtures for writes and failure injection.
- P4. Keep release and performance checks fail-closed on missing samples, coverage, query digests and timing regressions. Review each change to the frozen fixture, reference hardware or thresholds separately. Report cold, warm, worst and sample count. Never mix simulator and physical-device baselines.
- P5. Audit the production bridge and visible behavior separately. With explicit permission for device testing, use a read-only SQLite backup, an isolated Electron profile and a dedicated iOS QA bundle. Never attach production cloud credentials, overwrite the installed user app or send personal data to CI. Validate scope, identity, committed state and integrity. Remove private copies and the temporary app after testing. Keep only aggregate measurements. Mark untested or over-budget paths explicitly.


| Rule | Required behavior |
|---|---|
| PERF-01 | Single-card operations use indexed, target-scoped queries. Inspect the SQLite plan on compact and ordinary data. |
| PERF-02 | Local edits update only affected aggregates. Compare against full recomputation in tests. |
| PERF-03 | Unrelated cards and kanbans keep their identity and subscriptions. Verify the unaffected UI. |
| PERF-04 | Background work yields at safe boundaries, preserving FIFO, write barriers and eventual progress. |
| PERF-05 | Keep bulk computation away from React and the Swift main actor. Measure typing, event-loop stalls and frame delays. |
| PERF-06 | Bound large reads with pages or incremental updates. Test cursor continuity, cancellation and late responses. |
| PERF-07 | Scope reminder, hierarchy, note and sync side effects to affected entities. Include unloaded and generated children. |
| PERF-08 | Invalidate caches by affected fields, scope and generation. Compare reopened and live results. |
| PERF-09 | Hidden pages cannot block interactions. Cancel stale reads and yield idle prefetch. |
| PERF-10 | Optimistic feedback never bypasses confirmations, version checks or durable writes. Restore rejected changes and preserve undo. |

- Startup must read only shell settings before creating the main window. Do not block first paint on StoreKit/network verification. Initial workspace hydration reads every kanban shell for the restored project plus only the first root-card pages needed for the first rendered kanbans; root-card pages load on visibility/scroll, unrelated active projects are discovered only when selected or when a global surface needs them, and archived/deleted projects remain on demand.
- Hydration is scope-gated. Entering a project loads all of that project's lightweight kanban shells in one request so kanbans never appear progressively. Once discovered, project and kanban shells remain resident across project switches; do not impose a recent-project count limit or unload them into a dormant cache. Cards inside each kanban remain independently paged, and unvisited projects remain undiscovered until selected. Global surfaces may temporarily hydrate legacy resident card data one kanban per idle turn until each surface has its own database-backed page query; do not restore eager project-wide card hydration.
- Avoid repeated whole-workspace scans inside per-card loops. Build `Map`/`Set` indexes once per calculation.
- Paged execution contexts are invalidated by relevant persisted entity changes, including ancestors and predecessors. Loading/error states are separate from waiting: keep query rows visible, disable execution controls until classified, and allow retry. Exact blocker evaluation must not index unrelated resident kanbans.
- Task kanbans (including project inboxes) and the system inbox use the same bounded execution-context path as global paged lists. A parallel immediate parent does not rule out blockers inherited from an unloaded ancestor or its sequential predecessors.
- Skip blocker evaluation for parallel root cards without a future start time; they cannot be waiting. Large workspaces may contain tens of thousands of ordinary in-progress cards.
- Gate expensive page-specific calculations so hidden pages do not recompute them. Compute calendar entries only on the calendar tab and agenda groups only on the schedule tab.
- Schedule reads active task rows directly from SQLite with a stable `(effective schedule time, id)` cursor. Filter changes replace the query generation; automatic scroll-boundary loading appends bounded pages without hydrating unrelated projects.
- Schedule pagination is anchored at the start of today: current/future rows are returned in ascending time order first, followed by past rows in descending order. Entering Schedule therefore lands on today or the nearest upcoming group without hydrating and scanning the full result set in the renderer.
- Schedule pagination uses the SQLite next-page cursor as its loading authority. Its date-grouped list progressively renders lightweight rows rather than full card components.
- Every progressively paged user-facing surface must request the next page automatically when its scroll boundary approaches. Loading indicators are status-only and must not require or accept a user click.
- Reuse the compact down-overflow indicator on paged surfaces. At the bottom of a kanban, replace the scroll arrow with a non-interactive gray spinner while fetching a card page. After loading, show the arrow only when more content remains below the viewport. Keep the automatic pagination sentinel invisible there.
- Calendar tabs query SQLite by their exact visible day/week/month range. Fetch scheduled task rows and eligible recurrence rules in bounded cursor pages, cancelling the prior generation when the visible range or filters change; never hydrate projects or rebuild a whole-workspace renderer schedule index for Calendar.
- Calendar cursor pages must make guaranteed progress while the current range remains active. Yield between pages with cancellable tasks rather than idle-only callbacks, retain the current cursor for transient retries, and restart only when the range or filters actually change.
- Calendar rendering consumes the bounded card entities returned by its SQLite pages directly. Do not make it wait for those query-cache cards to finish a separate low-priority merge into the shared workspace index; that merge remains supplementary for cross-feature interactions.
- Calendar query-cache cards must be overlaid with the latest shared-index entity on every workspace-index version change. Shared lookup maps are mutated incrementally and keep stable references, so a memo that depends only on the map object will otherwise retain stale card titles and content until refresh.
- The sidebar Tag page reads matching active cards directly from SQLite with a stable `(updated_at, id)` cursor. The query is scoped by the selected tag subtree, project filter, and derived status; changing tags on a card refreshes that bounded query only after the narrow write succeeds. Do not hydrate every active project or scan `allCards` for this page.
- Pagination must bound calculation as well as rendering: do not fully filter, sort, or group a large result set before slicing the first page. Heavy fallback scans must run in cancellable idle chunks and stop immediately when the user leaves the page.
- Repeated counts and statistics should be maintained incrementally at card, kanban, and project scope. Prefer persisted kanban-level metadata aggregated to projects over renderer-time workspace scans; update affected metadata when a card mutation occurs.
- Pagination limits detail rows only. Every displayed total, completion/overdue count, focus aggregate, quota, and impact count must come from full SQLite aggregation or incrementally persisted metadata; never derive an authoritative statistic from resident `board.cards` pages.
- The statistics page loads both card buckets and historical focus totals as project-scoped SQLite aggregates only while Statistics is visible. It must not hydrate project card pages or focus records into renderer state; keep notes, directories, and recurrence rules themselves out of task statistics while preserving completed generated instances.
- Shared card, kanban, ownership, and hierarchy lookups come from the workspace index hook. Do not add parallel whole-workspace `Map`/`Set` construction in individual pages.
- Periodic background work must be metadata-gated. Timers and window-focus handlers may compare cached deadlines or dirty versions, but must not poll by scanning the workspace. Rebuild background indexes in cancellable idle chunks after relevant mutations.
- When a hidden window returns to the foreground, preserve an interaction grace period before resuming autosave, recurrence expansion, or index rebuilding so hover and navigation can paint first.
- Renderer background workers own reusable pure-computation indexes for unloaded or expensive views. Prepare compact worker payloads in cancellable idle chunks, version every request/result, and never send Markdown content or full workspace snapshots when ids and scheduling metadata are sufficient. Periodic worker refreshes may update time-derived indexes, while React only consumes compact results.
- Recurrence expansion must receive the ids of kanbans whose cached deadlines are actually due. A rule firing in one kanban must not build card or hierarchy indexes for unrelated kanbans.
- Global navigation must remain an urgent React update so it can preempt large project renders; do not wrap sidebar/page navigation in `startTransition`. Stop deriving and passing project-only card collections as soon as the active page no longer consumes them.
- Page-local navigation between Calendar and Overdue must remain inside the owning feature instead of updating the root workspace state. Persist it through the lightweight settings path, and derive tab-specific collections inside that feature so a tab click never rerenders the whole app.
- The overdue list queries SQLite directly with a stable `(due_at, id)` cursor and returns bounded card pages plus only their kanban shells. It must not trigger cross-project workspace hydration. Keep rendering progressively paged, reset its query/render budget when overdue filters change, and reuse shared lookup maps for the bounded resident results.
- The Important view queries SQLite directly with a stable `(updated_at, id)` cursor and bounded pages. Project/status/repeat filters belong in that query; opening Important must not hydrate unrelated projects or scan every resident card.
- Global query indexes are partial whenever practical: overdue, important, and schedule access paths index only active eligible rows. Add or adjust an index together with every new large-card query and verify its ordering matches the cursor.
- Project kanban surfaces mount every kanban immediately after the project's lightweight kanban shells load. Root cards remain progressively paged with full counts; locating or editing a card must immediately include its root branch in the render budget.
- Database-backed kanban pagination uses stable `(sort, id)` cursors, not large `OFFSET` scans. Root pages return roots plus persisted direct-child counts, not complete descendant branches. Expanding a parent loads its direct children through their own stable cursor in small idle batches; deeper levels load only when expanded. Locating may load the target ancestor/descendant context directly. Moving a parent across kanbans must update unloaded descendants recursively in SQLite. After hierarchy edits, invalidate only the old and new parent cursors and refresh their direct-child counts from SQLite; never clear every hierarchy page for one local edit.
- Keep navigation changes out of full undo descriptions and unnecessary persistence work.
- The renderer must never send a full workspace snapshot to persistence. Every mutation uses an entity-scoped SQLite command, and exit waits only for already submitted incremental writes.
- The main process must not expose a full-workspace read path. Startup returns shell settings/metadata plus bounded current-surface pages; cards are available only through stable kanban pages, exact context loads, or dedicated aggregate/search queries.
- Card drag previews must update only the affected kanban references and must not schedule persistence. Commit the final move through the narrow card-position persistence path; never serialize the full workspace merely to save ordering or reparenting.
- New cards and ordinary moves use sparse numeric sort keys. Insert before a sibling with a midpoint key (or extend the edge by one); do not renumber every sibling merely to add or move one card. Persist only the moved branch positions.
- Shared active-card indexes must patch changed kanbans incrementally. A structural edit in one project must not rebuild the active-card array for every other project.
- Database card-page appends must carry an incremental append marker into the shared index hook. Index only the newly returned page; never tear down and rebuild every previously loaded card in that kanban after each cursor advance.
- On project-local and inbox surfaces, shared renderer indexes must index only the current project plus the system inbox. Unrelated projects remain opaque kanban references; cross-project pages opt into broader card indexes only while they are visible.
- Cross-project database-backed pages scope shared renderer indexes to the card ids returned by their current bounded query pages. Merely opening Calendar, Overdue, Important, or Tags must not index every resident card in every selected project.
- Cards and kanban shells injected only for a global database-backed page are query-cache objects. Track them separately and evict them from renderer state when leaving that page or changing its subpage, without issuing persistence deletions or removing cards that were already resident through project pagination.
- Search queries SQLite directly and returns a bounded result page; opening search must not hydrate projects or rebuild a renderer-side whole-workspace text index. Locating an unloaded result loads only its kanban metadata, the target ancestor path, and a bounded window of 20 neighboring root branches on either side of the target root.
- Recurrence deadline discovery runs through an indexed SQLite query. UI timers only trigger the query; they must not scan resident kanbans, rebuild renderer recurrence indexes, or prepare workspace payloads. Load and expand only the due rule branches, persist their card deltas immediately, and patch a resident kanban only when that rule is currently loaded.
- Card tag assignment is a metadata-only mutation: persist it through the narrow tag-assignment path and update only the affected card/index entry; it must not trigger hierarchy, statistics, or whole-workspace change detection.
- Metadata-only edits to existing cards use the incremental card batch persistence path. Legacy state-only mutations are reconciled by entity deltas; they must not fall back to workspace replacement.
- A non-structural single-card edit must patch the shared renderer indexes and project/kanban metrics for that card only. Status, time, type, importance, and content edits must not rebuild every card index in a large kanban.
- Restoring projects/cards and resuming recurrence must persist changed and newly generated cards through the incremental card batch path; obsolete transient recurrence instances use the exact-id transactional delete path. Do not rely on a later full snapshot to reconcile restoration.
- Display, inbox, important, kanban-layout, theme, shortcut, focus-default, and schedule-default settings persist to their own `app_state` records. A settings-only change must never serialize the workspace.
- Keep large optional features lazy-loaded.
- Be careful with dependencies of top-level `useMemo` and effects: `now` updates from the focus timer can otherwise trigger workspace-wide recomputation.
- Workspace discovery and availability checks must remain read-only and must not run schema setup for every known workspace; migrate only the workspace being opened.
- Initial workspace hydration establishes the autosave baseline and must not trigger a full snapshot write. Defer recurrence maintenance until after the restored page can paint.
- Initial renderer hydration omits kanbans and cards owned by archived or deleted projects. Keep their project ids as deferred runtime metadata and load those descendants only when an archive-aware surface such as Search or Data Management needs them.
- The Settings shell, Display, Shortcuts, Cards, and System tabs must not hydrate archived/deleted descendants. Data Management reads bounded SQLite pages and restores entities through narrow lifecycle commands; archived/deleted project descendants never need to become resident merely to list or restore them.
- Data Management sorts by change time descending, ID ascending and entity type ascending. Continue from the last raw row before privacy filtering. A separately located record never advances the page. Discard stale reads on filter changes and workspace switches.
- Preserve loaded project/kanban shells and their pagination state across project switches. Memory control applies to card-page windows rather than to a fixed number of recently visited projects; locating a card should eventually open a bounded page window around the target instead of loading every preceding page.
- The current SQLite reader returns the authoritative normalized card model. Do not run the full shared compatibility normalizer again during ordinary startup; reserve it for untrusted imports or legacy switch results. Build workspace indexes in one pass and create search/location-only indexes lazily.
- Compatibility data repairs must be versioned one-time migrations. Never execute workspace-wide repair `UPDATE` statements on every database open.

## Localization

- Every new user-visible string must include Chinese and English through the existing localization helpers.
- Preserve the product rule that English UI says “kanban”. Legacy untranslated internal identifiers can remain `board`.
- Run `npm run check:i18n` after UI-copy changes.

## Working in this repository

- Keep main for integration and daily use. For parallel tasks, first run `npm run worktree:list` and use one linked checkout per task. From clean main run `npm run worktree:create -- <name>` and open the printed sibling directory in its own Codex window. Never edit another window's files or switch its branch. Existing linked checkouts may need the isolation changes merged before launching.
- Develop and commit only the assigned changes on `codex/<name>`. Run `npm run dev` inside that checkout. Use disposable data only. Never open personal databases or configure production sync in development. Keep dependencies, build outputs and test files independent.
- Run feature-specific tests and `npm run worktree:check` before handoff. Only the integration window may run `npm run worktree:merge -- <name>` after approval. Integrate one branch at a time. Inspect conflicts in the retained integration checkout. Never force cleanup or push without authorization. After closing its apps and confirming no local files are needed, `npm run worktree:clean -- <name>` removes a clean merged checkout and retains its branch and device profile.

- The worktree is often intentionally dirty. Preserve unrelated user changes and do not reset or revert broad areas.
- Use `rg` for code search and `apply_patch` for edits.
- Reuse existing shared components and operation functions before creating parallel implementations. Add small mode flags for view-specific differences.
- Do not change product behavior merely to make a test pass.
- For nontrivial UI changes, inspect stacking, clipping, narrow-width layout, active theme behavior, and both Chinese and English copy.

## Keeping this file current

- Treat this file as stable product guidance, not a complete description of the current implementation.
- Before relying on a rule, inspect the relevant current types, defaults, normalizers, operations, tests, and UI code.
- If code and this file conflict, do not silently follow either one:
  - For implementation details, follow the current code and update stale implementation notes here.
  - For product intent or user-visible behavior, report the conflict and ask before making a behavior-changing decision unless the current request clearly resolves it.
- Whenever a task changes a rule documented here, update the corresponding `AGENTS.md` section as part of the same change.
- Before finishing a material product-logic change, explicitly check whether this file needs an update.
- Remove obsolete rules instead of leaving historical alternatives in the main guidance.
- Keep unimplemented ideas explicitly labeled as proposals and never treat them as approved work.
- Do not copy transient debugging details, one-off screenshots, or temporary implementation experiments into this file.

## Verification

- Follow the acceptance matrix in [docs/qa.md](docs/qa.md). Establish the failing precondition, exercise the public interaction, verify the visible result and check state after leaving or reopening. For a bug fix, record whether the old failure was reproduced. Do not claim a root cause based solely on a passing regression.
- For changes to location, note-task navigation, hierarchy reveal, filters or page restoration run `npm run qa:navigation` in an isolated profile. Check the exact target, uniqueness, viewport, occlusion, highlight, free navigation and unchanged persisted preferences. Cover a hidden or unloaded target and a negative case. Keep retries off for acceptance and report intermittent failures.
- Report results by platform, including failed, skipped and untested scenarios. iOS compilation and static checks alone cannot establish touch behavior.

Run `npm run check:cross-platform` before a Mac release. Change the workspace schema version and shared preference keys in `contracts/kernel/v1/schema.json`, regenerate with `npm run generate:kernel-contracts`, and commit the TypeScript, Go, and Swift outputs together.

- Every reproducible defect fix must add or extend an automated regression test that fails for the original defect and passes with the fix. New behavior must receive coverage at the narrowest effective layer: pure logic in unit/contract tests, storage and IPC behavior in integration tests, and user interaction or cross-process behavior in Playwright E2E tests. If automation is genuinely impractical, document the reason and the exact manual verification performed in the handoff.
- Run the smallest relevant regression set during iteration. Run the broader release suite before packaging; successful routine test execution does not require an AI agent.

For ordinary renderer changes, run:

```bash
npm run check:architecture
npm run typecheck
npm run check:i18n
npx electron-vite build
git diff --check
```

For storage, preload, IPC, timer, packaging, purchase, or native changes, also run the relevant build/readiness checks from `package.json` and `build/README.md`. Do not run destructive database tests against a user's real workspace.

## Handoff expectations

Lead with the result. Mention material behavior changes and the verification performed. Do not claim visual behavior was manually verified unless the UI was actually run and inspected.
