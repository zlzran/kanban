import type { DatabaseSync } from 'node:sqlite'
import { localPageFields, sharedPreferenceKeys } from '../../application/kernel/generated/v1'

export function sharedPageFields(value: unknown): Record<string, unknown> {
  const fields = value && typeof value === 'object' && !Array.isArray(value) ? { ...value } as Record<string, unknown> : {}
  for (const key of localPageFields) delete fields[key]
  return fields
}

// Opt in business preferences only. New UI state stays on the device by default.
const shared = new Set<string>(sharedPreferenceKeys)

export function sharesPreference(key: string): boolean { return shared.has(key) }

// Only static keys above can become SQL literals.
export const sharedPreferenceKeysSQL = [...shared].map(key => `'${key}'`).join(',')
export const publishableSQL = `(entity_type <> 'app_state' OR entity_id IN (${sharedPreferenceKeysSQL}))`

/** Only for a disposable bootstrap copy, never a live workspace or user backup. */
export function prepareBootstrapCopy(copy: DatabaseSync): void {
  const statsTriggers = copy.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND (name GLOB 'local_stats_v[12]_*' OR name GLOB 'local_search_v1_*' OR name GLOB 'local_search_family1_*')").all()
    .map(({ name }) => `DROP TRIGGER "${String(name).replaceAll('"', '""')}";`).join('\n')
  const clearDerived = ['local_rule_progress', 'local_rule_slots']
    .filter(table => copy.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
    .map(table => `DELETE FROM ${table};`).join('\n')
  copy.exec(`PRAGMA secure_delete=ON;
    BEGIN IMMEDIATE;
    ${statsTriggers}
    DROP INDEX IF EXISTS local_stats_created;
    DROP INDEX IF EXISTS local_plain_search;
    DROP INDEX IF EXISTS local_body_search;
    DROP TABLE IF EXISTS local_search_family;
    DROP TABLE IF EXISTS local_search_pending;
    DROP TABLE IF EXISTS local_search_changes;
    DROP TABLE IF EXISTS local_status_order;
    DROP TABLE IF EXISTS local_stats_revision;
    DROP TABLE IF EXISTS local_stats_chunks;
    ${clearDerived}
    UPDATE boards SET height=NULL WHERE height IS NOT NULL;
    UPDATE app_state SET value_json=json_remove(value_json,${localPageFields.map(k => `'$.${k}'`).join(',')}) WHERE key='page_filter_settings';
    DELETE FROM app_state WHERE key NOT IN (${sharedPreferenceKeysSQL});
    DELETE FROM sync_outbox;
    DELETE FROM sync_inbox;
    DELETE FROM sync_conflicts;
    DELETE FROM metadata WHERE key IN ('sync_provider','sync_pull_cursor','sync_baseline_cursor',
      'sync_checkpoint_build','sync_runtime_error','sync_bootstrap_adopted');
    COMMIT;`)
}
