import type { DatabaseSync } from 'node:sqlite'
import { sharedPreferenceKeys } from '../../application/kernel/generated/v1'

// Opt in business preferences only. New UI state stays on the device by default.
const shared = new Set<string>(sharedPreferenceKeys)

export function sharesPreference(key: string): boolean { return shared.has(key) }

// Only static keys above can become SQL literals.
export const sharedPreferenceKeysSQL = [...shared].map(key => `'${key}'`).join(',')
export const publishableSQL = `(entity_type <> 'app_state' OR entity_id IN (${sharedPreferenceKeysSQL}))`

/** Only for a disposable bootstrap copy, never a live workspace or user backup. */
export function prepareBootstrapCopy(copy: DatabaseSync): void {
  copy.exec(`PRAGMA secure_delete=ON;
    BEGIN IMMEDIATE;
    DELETE FROM app_state WHERE key NOT IN (${sharedPreferenceKeysSQL});
    DELETE FROM sync_outbox;
    DELETE FROM sync_inbox;
    DELETE FROM sync_conflicts;
    DELETE FROM metadata WHERE key IN ('sync_provider','sync_pull_cursor','sync_baseline_cursor',
      'sync_checkpoint_build','sync_runtime_error');
    COMMIT;`)
}
