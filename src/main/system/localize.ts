import { appLanguage } from './appState'

export function mainLocalize(chinese: string, english: string): string {
  return appLanguage === 'en' ? english : chinese
}
