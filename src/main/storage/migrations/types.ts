import type { DatabaseSync } from 'node:sqlite'

export interface SchemaMigration {
  version: number
  name: string
  migrate(database: DatabaseSync): void
  verify(database: DatabaseSync): void
}

export interface SchemaMigrationResult {
  fromVersion: number
  toVersion: number
  appliedVersions: number[]
  legacyBaselineApplied: boolean
}
