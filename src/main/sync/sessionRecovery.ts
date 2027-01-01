// Only the kernel's explicit refusal before execution is recoverable here.
// Network failures, conflicts and missing files keep their normal handling.
export class SyncSessionExpired extends Error {
  constructor() { super('The current workspace is unavailable. Check its location and try again.') }
}

export async function withSyncRecovery<T>(
  attempt: () => Promise<T>, rebind: () => Promise<boolean>
): Promise<T> {
  try { return await attempt() }
  catch (error) {
    if (!(error instanceof SyncSessionExpired) || !await rebind()) throw error
    // Restart from the durable cursor. Never reuse a partial list of S3 results.
    return attempt()
  }
}
