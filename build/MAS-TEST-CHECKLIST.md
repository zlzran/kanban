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
- Export a `.zip` file through the Save dialog to Downloads, verify the archive
  is nonempty and passes `unzip -t`, then import it through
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
- After a verified purchase, disconnect and relaunch. Confirm Pro remains
  available offline, including after Restore Purchases and beyond 24 hours.
- Reconnect and refund the sandbox purchase. Relaunch or focus the app.
  A verified revocation immediately restores free limits without deleting data.
  Online absence alone has a 24-hour grace period except on explicit restore.
- In free mode, verify a third workspace and fourth non-deleted project
  are blocked. Create, move, and restore cards beyond 100, including notes.
  Cancel a backup import, then confirm it and verify the old files remain intact.
- Check the sixth user kanban and fourth active habit are blocked. Verify
  that archiving a habit releases a slot and archiving a kanban does not.
- Verify sync is suspended on downgrade while local files and privacy locks remain intact.
- Check the China storefront returns CNY 128 for the first 30 days and CNY 168 thereafter.

Check the signed App Sandbox entitlements for JIT, user-selected file read/write,
outbound connections for user-configured S3 sync and a listening socket for
the local Kernel. Confirm the Kernel binds only to loopback. Check both
localized display names without changing the executable or helper names.
