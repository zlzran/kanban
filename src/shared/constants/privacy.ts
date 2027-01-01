import type { ProjectPrivacySecurityQuestionId } from '../types'

export const PROJECT_PRIVACY_SECURITY_QUESTION_IDS: ProjectPrivacySecurityQuestionId[] = [
  'first_school',
  'childhood_nickname',
  'first_pet',
  'favorite_teacher',
  'childhood_street',
  'memorable_city'
]

export const isProjectPrivacySecurityQuestionId = (value: unknown): value is ProjectPrivacySecurityQuestionId =>
  typeof value === 'string' && PROJECT_PRIVACY_SECURITY_QUESTION_IDS.includes(value as ProjectPrivacySecurityQuestionId)
