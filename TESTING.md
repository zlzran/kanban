# YishanKanban testing

## Mac and iOS compatibility

Use `npm run check:cross-platform` for the Mac release baseline. Both `dist:mac` and `dist:mas` run this check before packaging. It uses disposable databases and an in-memory object store. It does not publish an app or connect to a production bucket.

The workspace version and shared settings live in `contracts/kernel/v1/schema.json`. Run `npm run generate:kernel-contracts` after changes. Verify Mac → Kernel → Mac saves in `tests/kernel-compat/writeCompatibility.ts`. Test bootstrap recovery separately in `tests/contracts/crossPlatformBootstrap.test.ts`.

After building Electron and the desktop Kernel, repeat the note Playwright tests with `YISHANKANBAN_KERNEL_WRITES=1`. This exercises the optional development path. The packaged Mac app still uses desktop storage. Compound note saves that create tasks must stay in one desktop transaction until the shared command accepts the tasks too.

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

Test failures retain a screenshot, video, and Playwright trace under `test-results/`. The HTML report is written to `playwright-report/`. Both locations are ignored by Git.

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
