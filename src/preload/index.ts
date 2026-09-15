import { contextBridge, ipcRenderer } from 'electron'
import type {
  BoardCard,
  BoardState,
  DatabaseInfo,
  DatabaseSwitchResult,
  SystemInfo
} from '../shared/types'

const api = {
  getSystemInfo: (): Promise<SystemInfo> => ipcRenderer.invoke('app:get-system-info'),
  setDockIcon: (dataUrl: string): Promise<boolean> => ipcRenderer.invoke('app:set-dock-icon', dataUrl),
  setDockFocusState: (state: 'none' | 'running' | 'paused', language: 'zh-CN' | 'en'): Promise<boolean> => ipcRenderer.invoke('focus:set-dock-state', state, language),
  setStatusBarFocus: (focus: BoardState['focus'], language: 'zh-CN' | 'en', settings: { dockTimerEnabled: boolean; statusBarTimerEnabled: boolean }): Promise<boolean> => ipcRenderer.invoke('focus:set-status-bar', focus, language, settings),
  onFocusTick: (callback: (timestamp: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, timestamp: number): void => callback(timestamp)
    ipcRenderer.on('focus:tick', listener)
    return () => ipcRenderer.removeListener('focus:tick', listener)
  },
  onFocusCompleted: (callback: (focus: NonNullable<BoardState['focus']> & { completedAt: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, focus: NonNullable<BoardState['focus']> & { completedAt: string }): void => callback(focus)
    ipcRenderer.on('focus:completed', listener)
    return () => ipcRenderer.removeListener('focus:completed', listener)
  },
  onDockFocusAction: (callback: (action: 'pause' | 'resume') => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: 'pause' | 'resume'): void => callback(action)
    ipcRenderer.on('focus:dock-action', listener)
    return () => ipcRenderer.removeListener('focus:dock-action', listener)
  },
  startShortcutCapture: (): Promise<boolean> => ipcRenderer.invoke('shortcut:capture-start'),
  cancelShortcutCapture: (): Promise<boolean> => ipcRenderer.invoke('shortcut:capture-cancel'),
  setInboxShortcut: (accelerator: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('shortcut:set-inbox', accelerator),
  quickAddInbox: (title: string, content: string): Promise<BoardCard> => ipcRenderer.invoke('inbox:quick-add', title, content),
  closeQuickInbox: (): Promise<boolean> => ipcRenderer.invoke('inbox:quick-close'),
  onQuickInboxAdded: (callback: (card: BoardCard) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, card: BoardCard): void => callback(card)
    ipcRenderer.on('inbox:quick-added', listener)
    return () => ipcRenderer.removeListener('inbox:quick-added', listener)
  },
  loadBoards: (): Promise<BoardState> => ipcRenderer.invoke('boards:load'),
  saveBoards: (state: BoardState): Promise<boolean> => ipcRenderer.invoke('boards:save', state),
  getDatabaseInfo: (): Promise<DatabaseInfo> => ipcRenderer.invoke('database:get-info'),
  createWorkspace: (name: string): Promise<DatabaseSwitchResult> => ipcRenderer.invoke('workspace:create', name),
  switchWorkspace: (id: string): Promise<DatabaseSwitchResult> => ipcRenderer.invoke('workspace:switch', id),
  renameWorkspace: (id: string, name: string): Promise<DatabaseInfo> => ipcRenderer.invoke('workspace:rename', id, name),
  importWorkspace: (name: string): Promise<DatabaseSwitchResult | null> => ipcRenderer.invoke('workspace:import', name),
  exportWorkspace: (): Promise<string | null> => ipcRenderer.invoke('workspace:export'),
  revealDatabase: (): Promise<boolean> => ipcRenderer.invoke('database:reveal')
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // This branch only supports environments where context isolation was explicitly disabled.
  const target = window as typeof window & {
    api: typeof api
  }
  target.api = api
}
