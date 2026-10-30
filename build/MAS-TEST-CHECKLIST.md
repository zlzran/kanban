# YishanKanban MAS sandbox test checklist

Use the `mas-dev` build for this test. Start with a new test workspace so the
App Sandbox container is tested instead of an existing development database.

## Automated checks

1. Run `npm run check:mas -- --development`.
2. Run `npm run dist:mas:dev`.
3. Run `npm run check:mas:artifact -- "/full/path/to/YishanKanban.app"`.

## Interactive checks

- Launch the app, create a workspace, quit, and relaunch. Confirm its SQLite
  data and workspace name remain available.
- Export a `.circlebackup` file through the Save dialog, then import it through
  the Open dialog. Confirm the imported workspace opens and is independent of
  the original.
- Use “Show in Finder”. Confirm Finder opens the sandboxed workspace location.
- Configure the global quick-inbox shortcut, switch to another application,
  and trigger it. Confirm the quick-inbox window opens and can save a card.
- Start a focus timer. Confirm the menu-bar tray item appears, updates, and its
  pause/resume/show-app menu works.
- Close and reopen the quick-inbox window and the main window. Confirm no blank
  renderer or permission error appears.
- With a Sandbox Apple Account, confirm the Pro product
  `com.seanran.yishankanban.pro` shows its localized price, completes a purchase,
  unlocks immediately, and remains unlocked after relaunching.
- Remove the local app data or test on another Mac, choose “Restore purchases”,
  and confirm the lifetime Pro unlock is restored.
- In App Store Connect sandbox purchase history, refund the test purchase.
  Relaunch or focus YishanKanban and confirm the entitlement warning appears. For a
  normal background verification, confirm the app returns to free limits after
  the 24-hour safety window. For an immediate test, choose “Restore purchases”
  and confirm the app returns to free limits without deleting existing data.
- In free mode, confirm the third workspace, fourth project in one workspace,
  and 101st counted card in one project are blocked without deleting existing
  data. Confirm recurring generated instances and Inbox cards remain available.

The source audit found no direct network, camera, microphone, location, USB,
printing, or persistent access to arbitrary external files. The MAS entitlement
file therefore intentionally grants only App Sandbox, Electron/V8 JIT, and
user-selected file read/write access.
