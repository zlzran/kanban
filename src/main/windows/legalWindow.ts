import { app, BrowserWindow, ipcMain } from 'electron'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const version = '1.1'

/** Resolve before starting the workspace, shortcuts, or sync. The caller closes
 * the hidden welcome window once its replacement exists (also on Windows). */
export async function requestLegalAcceptance(): Promise<false | (() => void)> {
  const path = join(app.getPath('userData'), 'legal-acceptance.json')
  try {
    const receipt = JSON.parse(await readFile(path, 'utf8'))
    if (receipt.version === version && typeof receipt.acceptedAt === 'string' &&
        Number.isFinite(Date.parse(receipt.acceptedAt))) return () => {}
  } catch { /* Missing or unreadable receipt requires a fresh decision. */ }

  const welcome = new BrowserWindow({
    width: 800, height: 740, minWidth: 380, minHeight: 460, show: false,
    autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, devTools: !app.isPackaged }
  })
  welcome.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  welcome.webContents.on('will-navigate', event => event.preventDefault())
  return new Promise(resolve => {
    let saving = false
    const channel = 'legal:accept'
    welcome.once('closed', () => {
      ipcMain.removeHandler(channel)
      resolve(false)
    })
    ipcMain.handle(channel, async event => {
      if (saving || event.sender !== welcome.webContents || event.senderFrame !== welcome.webContents.mainFrame) return false
      saving = true
      const temp = path + '.' + randomUUID()
      try {
        await writeFile(temp, JSON.stringify({ version, acceptedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 })
        await rename(temp, path)
      } catch {
        await rm(temp, { force: true }).catch(() => {})
        saving = false
        return false
      }
      if (welcome.isDestroyed()) return false
      welcome.hide()
      resolve(() => { if (!welcome.isDestroyed()) welcome.destroy() })
      return true
    })
    const dev = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
    const loading = dev ? welcome.loadURL(dev + '?mode=legal')
      : welcome.loadFile(join(__dirname, '../renderer/index.html'), { query: { mode: 'legal' } })
    void loading.then(() => {
      if (!welcome.isDestroyed() && (app.isPackaged || process.env.YISHANKANBAN_E2E !== '1')) welcome.show()
    }).catch(() => { if (!welcome.isDestroyed()) welcome.destroy() })
  })
}
