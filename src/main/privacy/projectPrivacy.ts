import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { currentDatabase } from '../storage/connection'
import { enqueueSyncChange } from '../storage/syncOutbox'
import { isProjectPrivacySecurityQuestionId } from '../../shared/constants'
import type { ProjectPrivacySecurityAnswer, ProjectPrivacySecurityQuestionId, ProjectPrivacyState } from '../../shared/types'

const scrypt = promisify(scryptCallback)
const KEY = 'project_privacy'
const MIN_PASSWORD_LENGTH = 8

interface LegacyStoredPrivacySettings {
  version: 1
  privateProjectIds: string[]
  passwordSalt: string
  passwordHash: string
  recoverySalt: string
  recoveryHash: string
}

interface StoredSecurityQuestion {
  questionId: ProjectPrivacySecurityQuestionId
  answerSalt: string
  answerHash: string
}

interface CurrentStoredPrivacySettings {
  version: 2
  privateProjectIds: string[]
  passwordSalt: string
  passwordHash: string
  securityQuestions: [StoredSecurityQuestion, StoredSecurityQuestion]
}

type StoredPrivacySettings = LegacyStoredPrivacySettings | CurrentStoredPrivacySettings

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
    if (typeof value.passwordSalt !== 'string' || typeof value.passwordHash !== 'string') return null
    const base = {
      privateProjectIds: Array.isArray(value.privateProjectIds) ? [...new Set(value.privateProjectIds.filter((id): id is string => typeof id === 'string' && Boolean(id)))] : [],
      passwordSalt: value.passwordSalt,
      passwordHash: value.passwordHash
    }
    if (value.version === 1 && typeof value.recoverySalt === 'string' && typeof value.recoveryHash === 'string') {
      return { version: 1, ...base, recoverySalt: value.recoverySalt, recoveryHash: value.recoveryHash }
    }
    const questions = (value as Partial<CurrentStoredPrivacySettings>).securityQuestions
    if (value.version !== 2 || !Array.isArray(questions) || questions.length !== 2) return null
    const normalized = questions.filter((question): question is StoredSecurityQuestion => Boolean(question)
      && isProjectPrivacySecurityQuestionId(question.questionId)
      && typeof question.answerSalt === 'string' && typeof question.answerHash === 'string')
    if (normalized.length !== 2 || normalized[0].questionId === normalized[1].questionId) return null
    return { version: 2, ...base, securityQuestions: [normalized[0], normalized[1]] }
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

function normalizeAnswer(answer: string): string {
  return answer.trim().replace(/\s+/g, ' ').toLowerCase()
}

function validAnswers(value: unknown): value is [ProjectPrivacySecurityAnswer, ProjectPrivacySecurityAnswer] {
  return Array.isArray(value) && value.length === 2
    && value.every((item) => item && typeof item === 'object'
      && isProjectPrivacySecurityQuestionId((item as ProjectPrivacySecurityAnswer).questionId)
      && typeof (item as ProjectPrivacySecurityAnswer).answer === 'string'
      && normalizeAnswer((item as ProjectPrivacySecurityAnswer).answer).length >= 2)
    && value[0].questionId !== value[1].questionId
}

async function hashSecurityAnswers(answers: [ProjectPrivacySecurityAnswer, ProjectPrivacySecurityAnswer]): Promise<[StoredSecurityQuestion, StoredSecurityQuestion]> {
  const values = await Promise.all(answers.map(async ({ questionId, answer }) => {
    const hashed = await makeHash(normalizeAnswer(answer))
    return { questionId, answerSalt: hashed.salt, answerHash: hashed.hash }
  }))
  return [values[0], values[1]]
}

function publicState(stored = loadStored()): ProjectPrivacyState {
  return {
    configured: Boolean(stored),
    unlocked: Boolean(stored && unlocked),
    privateProjectIds: stored?.privateProjectIds || [],
    securityQuestionIds: stored?.version === 2 ? stored.securityQuestions.map((question) => question.questionId) : [],
    needsSecurityQuestions: stored?.version === 1
  }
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

export async function setupProjectPrivacy(password: unknown, answers: unknown): Promise<ProjectPrivacyState> {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_SHORT')
  if (!validAnswers(answers)) throw new Error('INVALID_SECURITY_QUESTIONS')
  if (loadStored()) throw new Error('ALREADY_CONFIGURED')
  const [passwordValue, securityQuestions] = await Promise.all([makeHash(password), hashSecurityAnswers(answers)])
  const stored: CurrentStoredPrivacySettings = {
    version: 2, privateProjectIds: [], passwordSalt: passwordValue.salt, passwordHash: passwordValue.hash,
    securityQuestions
  }
  saveStored(stored)
  unlocked = true
  return publicState(stored)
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

export async function recoverProjectPrivacy(answers: unknown, newPassword: unknown): Promise<ProjectPrivacyState> {
  const stored = loadStored()
  if (!stored || stored.version !== 2 || !validAnswers(answers)) throw new Error('INVALID_SECURITY_ANSWERS')
  const submitted = new Map(answers.map((answer) => [answer.questionId, normalizeAnswer(answer.answer)]))
  const verified = await Promise.all(stored.securityQuestions.map((question) => {
    const answer = submitted.get(question.questionId)
    return answer ? matches(answer, question.answerSalt, question.answerHash) : Promise.resolve(false)
  }))
  if (!verified.every(Boolean)) throw new Error('INVALID_SECURITY_ANSWERS')
  if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_SHORT')
  const passwordValue = await makeHash(newPassword)
  const next: CurrentStoredPrivacySettings = { ...stored, passwordSalt: passwordValue.salt, passwordHash: passwordValue.hash }
  saveStored(next)
  unlocked = true
  return publicState(next)
}

export async function setProjectPrivacySecurityQuestions(password: unknown, answers: unknown): Promise<ProjectPrivacyState> {
  const stored = loadStored()
  if (!stored || !unlocked) throw new Error('PRIVACY_LOCKED')
  if (typeof password !== 'string' || !await matches(password, stored.passwordSalt, stored.passwordHash)) throw new Error('INVALID_PASSWORD')
  if (!validAnswers(answers)) throw new Error('INVALID_SECURITY_QUESTIONS')
  const securityQuestions = await hashSecurityAnswers(answers)
  const next: CurrentStoredPrivacySettings = {
    version: 2,
    privateProjectIds: stored.privateProjectIds,
    passwordSalt: stored.passwordSalt,
    passwordHash: stored.passwordHash,
    securityQuestions
  }
  saveStored(next)
  return publicState(next)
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
