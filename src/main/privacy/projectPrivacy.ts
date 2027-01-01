import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { currentDatabase } from '../storage/connection'
import { enqueueSyncChange } from '../storage/syncOutbox'
import { isProjectPrivacySecurityQuestionId } from '../../shared/constants'
import type { ProjectPrivacySecurityAnswer, ProjectPrivacySecurityQuestionId, ProjectPrivacyState } from '../../shared/types'

const scrypt = promisify(scryptCallback)
const KEY = 'project_privacy'
const ACCESS = 'project_privacy_access'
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
let unlockedHash = ''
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
  const legacy = loadLocalRecovery()
  const row = currentDatabase().prepare('SELECT value_json FROM app_state WHERE key=?').get(ACCESS) as { value_json: string } | undefined
  if (!row) return legacy
  const policy = JSON.parse(row.value_json) as StoredPrivacySettings
  if (!Array.isArray(policy.privateProjectIds) || !policy.passwordHash || !policy.passwordSalt) throw new Error('PRIVACY_LOCKED')
  if (unlockedHash !== policy.passwordHash) unlocked = false
  const { privateProjectIds, passwordSalt, passwordHash } = policy
  if (policy.version === 2) {
    const questions = policy.securityQuestions
    if (!Array.isArray(questions) || questions.length !== 2 || questions[0]?.questionId === questions[1]?.questionId ||
        questions.some(q => !q || !isProjectPrivacySecurityQuestionId(q.questionId) ||
          typeof q.answerSalt !== 'string' || Buffer.from(q.answerSalt, 'base64').length !== 16 ||
          typeof q.answerHash !== 'string' || Buffer.from(q.answerHash, 'base64').length !== 32)) throw new Error('PRIVACY_LOCKED')
    return policy
  }
  if (policy.version !== 1) throw new Error('PRIVACY_LOCKED')
  // Only use legacy questions for their exact original workspace password.
  if (legacy?.passwordHash === passwordHash && legacy.passwordSalt === passwordSalt) return { ...legacy, privateProjectIds }
  return { version: 1, privateProjectIds, passwordSalt, passwordHash, recoverySalt: '', recoveryHash: '' }
}

function loadLocalRecovery(): StoredPrivacySettings | null {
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

function saveStored(value: StoredPrivacySettings, previous: StoredPrivacySettings | null): void {
  const database = currentDatabase()
  const updatedAt = new Date().toISOString()
  database.exec('BEGIN IMMEDIATE')
  try {
    const latest = loadStored()
    if (database.prepare("SELECT 1 FROM metadata WHERE key='sync_protocol' AND value IN ('2','2.1')").get() &&
      database.prepare("SELECT 1 FROM v2_inbox WHERE reason='privacy' AND due<0 LIMIT 1").get()) throw new Error('PRIVACY_LOCKED')
    if (latest?.passwordHash !== previous?.passwordHash || JSON.stringify(latest) !== JSON.stringify(previous) ||
      JSON.stringify(latest?.privateProjectIds) !== JSON.stringify(previous?.privateProjectIds)) throw new Error('PRIVACY_LOCKED')
    database.prepare(`INSERT INTO app_state (key,value_json,updated_at) VALUES (?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,
      record_version=app_state.record_version+1`).run(KEY, JSON.stringify(value), updatedAt)
    if (value.version === 2 || previous?.passwordHash !== value.passwordHash) {
      const access = { version: value.version, passwordSalt: value.passwordSalt, passwordHash: value.passwordHash,
        privateProjectIds: value.privateProjectIds,
        ...(value.version === 2 ? { securityQuestions: value.securityQuestions } : {}) }
      database.prepare(`INSERT INTO app_state(key,value_json,updated_at) VALUES (?,?,?)
        ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at,
        record_version=app_state.record_version+1`).run(ACCESS, JSON.stringify(access), updatedAt)
      if (database.prepare("SELECT 1 FROM metadata WHERE key='sync_protocol' AND value IN ('2','2.1')").get()) {
        database.prepare(`INSERT INTO v2_local_policy
          SELECT 1,lower(hex(randomblob(16))),COALESCE((SELECT op FROM v2_fields WHERE kind='privacy' AND entity=? AND field='policy'),''),
          value_json,? FROM app_state WHERE key=?
          ON CONFLICT(singleton) DO UPDATE SET id=excluded.id,policy=excluded.policy,changed=excluded.changed`).run(ACCESS, Date.now(), ACCESS)
      } else {
        enqueueSyncChange(database, 'app_state', ACCESS, 'upsert', { value: access, updatedAt })
      }
    }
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
  const original = currentDatabase()
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_SHORT')
  if (!validAnswers(answers)) throw new Error('INVALID_SECURITY_QUESTIONS')
  if (loadStored()) throw new Error('ALREADY_CONFIGURED')
  const [passwordValue, securityQuestions] = await Promise.all([makeHash(password), hashSecurityAnswers(answers)])
  const stored: CurrentStoredPrivacySettings = {
    version: 2, privateProjectIds: [], passwordSalt: passwordValue.salt, passwordHash: passwordValue.hash,
    securityQuestions
  }
  if (original !== currentDatabase()) throw new Error('PRIVACY_LOCKED')
  saveStored(stored, null)
  return publicState(stored)
}

export function acceptKernelPrivacy(unlockedByKernel: boolean): ProjectPrivacyState {
  const stored = loadStored()
  unlocked = Boolean(stored && unlockedByKernel)
  unlockedHash = unlocked ? stored!.passwordHash : ''
  return publicState(stored)
}

export function lockProjectPrivacy(): ProjectPrivacyState {
  bindDatabase()
  unlocked = false
  return publicState()
}

export async function recoverProjectPrivacy(answers: unknown, newPassword: unknown): Promise<ProjectPrivacyState> {
  const original = currentDatabase()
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
  if (original !== currentDatabase()) throw new Error('PRIVACY_LOCKED')
  saveStored(next, stored)
  unlocked = false
  return publicState(next)
}

export async function setProjectPrivacySecurityQuestions(password: unknown, answers: unknown): Promise<ProjectPrivacyState> {
  const original = currentDatabase()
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
  if (original !== currentDatabase()) throw new Error('PRIVACY_LOCKED')
  saveStored(next, stored)
  return publicState(next)
}

export async function changeProjectPrivacyPassword(currentPassword: unknown, newPassword: unknown): Promise<ProjectPrivacyState> {
  const original = currentDatabase()
  const stored = loadStored()
  if (!stored || !unlocked) throw new Error('PRIVACY_LOCKED')
  if (typeof currentPassword !== 'string' || !await matches(currentPassword, stored.passwordSalt, stored.passwordHash)) throw new Error('INVALID_PASSWORD')
  if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) throw new Error('PASSWORD_TOO_SHORT')
  const passwordValue = await makeHash(newPassword)
  const next = { ...stored, passwordSalt: passwordValue.salt, passwordHash: passwordValue.hash }
  if (original !== currentDatabase()) throw new Error('PRIVACY_LOCKED')
  saveStored(next, stored)
  return publicState(next)
}
