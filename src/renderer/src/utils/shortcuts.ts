import type React from 'react'

export function formatShortcut(accelerator: string | null | undefined): string {
  const mac = navigator.platform.toLowerCase().includes('mac')
  return (accelerator || '').split('+').filter(Boolean).map((part) => ({
    CommandOrControl: mac ? '⌘' : 'Ctrl', Command: '⌘', Control: mac ? '⌃' : 'Ctrl',
    Shift: mac ? '⇧' : 'Shift', Alt: mac ? '⌥' : 'Alt'
  }[part] || part)).join(' ')
}

export function canonicalShortcut(accelerator: string | null | undefined): string {
  const replacement = navigator.platform.toLowerCase().includes('mac') ? 'Command' : 'Control'
  return (accelerator || '').split('+').map((part) => part === 'CommandOrControl' ? replacement : part).join('+')
}

export function acceleratorFromEvent(event: React.KeyboardEvent): string | null {
  if (['Meta', 'Control', 'Shift', 'Alt'].includes(event.key)) return null
  const keyAliases: Record<string, string> = {
    ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Escape: 'Esc', ',': 'Comma', '.': 'Period', '/': '/', ';': ';', "'": "'", '[': '[', ']': ']'
  }
  const key = keyAliases[event.key] || (event.key.length === 1 ? event.key.toUpperCase() : event.key)
  const modifiers: string[] = []
  if (event.metaKey) modifiers.push('Command')
  if (event.ctrlKey) modifiers.push('Control')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (modifiers.length === 0 && !/^F\d{1,2}$/.test(key)) return null
  return [...modifiers, key].join('+')
}

export function shortcutMatches(event: KeyboardEvent, accelerator: string | null | undefined, expectedKey?: string): boolean {
  if (!accelerator) return false
  const parts = accelerator.split('+').filter(Boolean)
  const configuredKey = expectedKey || parts.at(-1) || ''
  const isMac = navigator.platform.toLowerCase().includes('mac')
  const commandOrControl = parts.includes('CommandOrControl')
  const requiresMeta = parts.includes('Command') || (commandOrControl && isMac)
  const requiresControl = parts.includes('Control') || (commandOrControl && !isMac)
  const requiresAlt = parts.includes('Alt')
  const requiresShift = parts.includes('Shift')
  if (event.metaKey !== requiresMeta || event.ctrlKey !== requiresControl
    || event.altKey !== requiresAlt || event.shiftKey !== requiresShift) return false
  const aliases: Record<string, string> = {
    ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Escape: 'Esc', ',': 'Comma', '.': 'Period', '/': '/', ';': ';', "'": "'", '[': '[', ']': ']'
  }
  const eventKey = aliases[event.key] || (event.key.length === 1 ? event.key.toUpperCase() : event.key)
  return eventKey === configuredKey
}

export function indexedShortcutMatches(event: KeyboardEvent, accelerator: string, maximum: number): number | null {
  if (!/^[1-9]$/.test(event.key)) return null
  const index = Number(event.key)
  if (index > maximum || !shortcutMatches(event, accelerator, event.key)) return null
  return index
}

export function normalizeIndexedShortcut(accelerator: string): string {
  return [...accelerator.split('+').slice(0, -1), '1'].join('+')
}

export function formatIndexedShortcut(accelerator: string, maximum: number): string {
  const modifiers = accelerator.split('+').slice(0, -1)
  return `${formatShortcut([...modifiers, '1'].join('+'))}…${maximum}`
}
