import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { currentDatabase } from '../storage/connection'
import { enqueueSyncChange } from '../storage/syncOutbox'
import type { ProjectPrivacySetupResult, ProjectPrivacyState } from '../../shared/types'

const scrypt = promisify(scryptCallback)
const KEY = 'project_privacy'
const MIN_PASSWORD_LENGTH = 8

interface StoredPrivacySettings {
  version: 1
  privateProjectIds: string[]
  passwordSalt: string
  passwordHash: string
  recoverySalt: string
  recoveryHash: string
}

let unlocked = false
let activeDatabase: object | null = null

function bindDatabase(): void {
  const database = currentDatabase()
  if (activeDatabase !== database) {
    activeDatabase = database
    unlocked = false
  }
}

function loadStored(): StoredPrivacySettings | null {
  bindDatabase()
  const row = currentDatabase().prepare('SELECT value_json FROM app_state WHERE key=?').get(KEY) as { value_json: string } | undefined
  if (!row) return null
  try {
    const value = JSON.parse(row.value_json) as Partial<StoredPrivacySettings>
    if (value.version !== 1 || typeof value.passwordSalt !== 'string' || typeof value.passwordHash !== 'string'
      || typeof value.recoverySalt !== 'string' || typeof value.recoveryHash !== 'string') return null
    return {
      version: 1,
      privateProjectIds: Array.isArray(value.privateProjectIds) ? [...new Set(value.privateProjectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))] : [],
      passwordSalt: value.passwordSalt,
      passwordHash: value.passwordHash,
      recoverySalt: value.recoverySalt,
      recoveryHash: value.recoveryHash
    }
  } catch { return null }
}

function saveStored(value: StoredPrivacySettings): void {
  const database = currentDatabase()
  const updatedAt = new Date().toISOString()
  database.exec('BEGIN IMMEDIATE')
  try {
    database.prepare(`INSERT INTO app_state (key,value_json,updated_at) VALUES (?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,
      record_version=app_state.record_version+1`).run(KEY, JSON.stringify(value), updatedAt)
    enqueueSyncChange(database, 'app_state', KEY, 'upsert', { value, updatedAt })
    database.exec('COMMIT')
  } catch (error) {
    try { database.exec('ROLLBACK') } catch { /* transaction already closed */ }
    throw error
  }
}

async function derive(secret: string, salt: string): Promise<Buffer> {
  return await scrypt(secret, Buffer.from(salt, 'base64'), 32) as Buffer
}

async function makeHash(secret: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16).toString('base64')
  return { salt, hash: (await derive(secret, salt)).toString('base64') }
}

async function matches(secret: string, salt: string, expected: string): Promise<boolean> {
  const actual = await derive(secret, salt)
  const expectedBytes = Buffer.from(expected, 'base64')
  return actual.length === expectedBytes.length && timingSafeEqual(actual, expectedBytes)
}

function recoveryCode(): string {
  return randomBytes(24).toString('hex').toUpperCase().match(/.{1,6}/g)?.join('-') || ''
}

function publicState(stored = loadStored()): ProjectPrivacyState {
  return { configured: Boolean(stored), unlocked: Boolean(stored && unlocked), privateProjectIds: stored?.privateProjectIds || [] }
}

export function getProjectPrivacyState(): ProjectPrivacyState { return publicState() }

export function lockedPrivateProjectIds(): string[] {
  const stored = loadStored()
  return stored && !unlocked ? stored.privateProjectIds : []
}

export function scopeProjectIds(value: unknown): string[] {
  const requested = Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && Boolean(id)) : []
  const stored = loadStored()
  if (!stored || unlocked) return requested
  const hidden = new Set(stored.privateProjectIds)
  const visible = requested.length ? requested.filter((id) => !hidden.has(id)) : (currentDatabase().prepare('SELECT id FROM projects').all() as Array<{ id: string }>).map((row) => row.id).filter((id) => !hidden.has(id))
  return visible.length ? visible : ['__no_visible_projects__']
}

export function scopeProjectQuery<T>(value: T): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const query = value as T & { projectId?: unknown; projectIds?: unknown }
  const requested = typeof query.projectId === 'string' && query.projectId ? [query.projectId] : query.projectIds
  const projectIds = scopeProjectIds(requested)
  return { ...query, projectId: undefined, projectIds } as T
}

export async function setupProjectPrivacy(password: unknown): Promise<ProjectPrivacySetupResult> {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_SHORT')
  if (loadStored()) throw new Error('ALREADY_CONFIGURED')
  const code = recoveryCode()
  const [passwordValue, recoveryValue] = await Promise.all([makeHash(password), makeHash(code)])
  const stored: StoredPrivacySettings = {
    version: 1, privateProjectIds: [], passwordSalt: passwordValue.salt, passwordHash: passwordValue.hash,
    recoverySalt: recoveryValue.salt, recoveryHash: recoveryValue.hash
  }
  saveStored(stored)
  unlocked = true
  return { ...publicState(stored), recoveryCode: code }
}

export async function unlockProjectPrivacy(password: unknown): Promise<ProjectPrivacyState> {
  const stored = loadStored()
  if (!stored || typeof password !== 'string' || !await matches(password, stored.passwordSalt, stored.passwordHash)) throw new Error('INVALID_PASSWORD')
  unlocked = true
  return publicState(stored)
}

export function lockProjectPrivacy(): ProjectPrivacyState {
  bindDatabase()
  unlocked = false
  return publicState()
}

export async function recoverProjectPrivacy(code: unknown, newPassword: unknown): Promise<ProjectPrivacySetupResult> {
  const stored = loadStored()
  if (!stored || typeof code !== 'string' || !await matches(code.trim().toUpperCase(), stored.recoverySalt, stored.recoveryHash)) throw new Error('INVALID_RECOVERY_CODE')
  if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_SHORT')
  const nextCode = recoveryCode()
  const [passwordValue, recoveryValue] = await Promise.all([makeHash(newPassword), makeHash(nextCode)])
  const next = { ...stored, passwordSalt: passwordValue.salt, passwordHash: passwordValue.hash, recoverySalt: recoveryValue.salt, recoveryHash: recoveryValue.hash }
  saveStored(next)
  unlocked = true
  return { ...publicState(next), recoveryCode: nextCode }
}

export async function rotateProjectPrivacyRecoveryCode(password: unknown): Promise<ProjectPrivacySetupResult> {
  const stored = loadStored()
  if (!stored || !unlocked) throw new Error('PRIVACY_LOCKED')
  if (typeof password !== 'string' || !await matches(password, stored.passwordSalt, stored.passwordHash)) throw new Error('INVALID_PASSWORD')
  const code = recoveryCode()
  const recoveryValue = await makeHash(code)
  const next = { ...stored, recoverySalt: recoveryValue.salt, recoveryHash: recoveryValue.hash }
  saveStored(next)
  return { ...publicState(next), recoveryCode: code }
}

export async function changeProjectPrivacyPassword(currentPassword: unknown, newPassword: unknown): Promise<ProjectPrivacyState> {
  const stored = loadStored()
  if (!stored || !unlocked) throw new Error('PRIVACY_LOCKED')
  if (typeof currentPassword !== 'string' || !await matches(currentPassword, stored.passwordSalt, stored.passwordHash)) throw new Error('INVALID_PASSWORD')
  if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_SHORT')
  const passwordValue = await makeHash(newPassword)
  const next = { ...stored, passwordSalt: passwordValue.salt, passwordHash: passwordValue.hash }
  saveStored(next)
  return publicState(next)
}

export function setProjectPrivate(projectId: unknown, isPrivate: unknown): ProjectPrivacyState {
  const stored = loadStored()
  if (!stored || !unlocked) throw new Error('PRIVACY_LOCKED')
  if (typeof projectId !== 'string' || !projectId || typeof isPrivate !== 'boolean') throw new Error('INVALID_PROJECT')
  if (!currentDatabase().prepare('SELECT 1 AS found FROM projects WHERE id=? LIMIT 1').get(projectId)) throw new Error('INVALID_PROJECT')
  const ids = new Set(stored.privateProjectIds)
  if (isPrivate) ids.add(projectId); else ids.delete(projectId)
  const next = { ...stored, privateProjectIds: [...ids] }
  saveStored(next)
  return publicState(next)
}
