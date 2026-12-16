import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, net, protocol, shell, nativeTheme } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { extname, join, normalize, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SUPPORTED_EXTS, type FileFilter, type Settings } from '../shared/types'

const isDev = !app.isPackaged && !!process.env['ELECTRON_RENDERER_URL']
const APP_ID = 'Workspace'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  }
])

const defaultSettings: Settings = {
  lang: 'ru',
  theme: 'light',
  hints: false,
  recent: [],
  signatures: [],
  pdfSidebar: true
}

let settings: Settings = { ...defaultSettings }
let win: BrowserWindow | null = null
let forceClose = false
const pendingFiles: string[] = []

const userData = () => app.getPath('userData')
const settingsFile = () => join(userData(), 'settings.json')
const sessionFile = () => join(userData(), 'session.json')
const recoveryDir = () => join(userData(), 'recovery')

function loadSettings(): void {
  try {
    settings = { ...defaultSettings, ...JSON.parse(readFileSync(settingsFile(), 'utf8')) }
  } catch {
    settings = { ...defaultSettings }
  }
}

let saveTimer: NodeJS.Timeout | null = null
function saveSettingsSoon(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(saveSettingsNow, 300)
}
function saveSettingsNow(): void {
  try {
    mkdirSync(userData(), { recursive: true })
    writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), 'utf8')
  } catch (e) {
    console.error('settings save failed', e)
  }
}

function fileArgs(argv: string[]): string[] {
  return argv
    .slice(app.isPackaged ? 1 : 2)
    .filter((a) => !a.startsWith('-') && SUPPORTED_EXTS.includes(extname(a).slice(1).toLowerCase()) && existsSync(a))
}

function themeColors(): { color: string; symbolColor: string; bg: string } {
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors)
  return dark
    ? { color: '#202124', symbolColor: '#e6e6e6', bg: '#16171a' }
    : { color: '#e9ebef', symbolColor: '#2b2d31', bg: '#f4f5f7' }
}

function createWindow(): void {
  const colors = themeColors()
  const b = settings.bounds
  win = new BrowserWindow({
    width: b?.width ?? 1320,
    height: b?.height ?? 840,
    x: b?.x,
    y: b?.y,
    minWidth: 900,
    minHeight: 560,
    show: false,
    backgroundColor: colors.bg,
    title: 'Workspace',
    icon: join(__dirname, '../../resources/icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: colors.color, symbolColor: colors.symbolColor, height: 40 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  win.setMenuBarVisibility(false)
  if (settings.maximized) win.maximize()
  win.once('ready-to-show', () => win?.show())
  win.webContents.setVisualZoomLevelLimits(1, 1)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://') && !url.startsWith(process.env['ELECTRON_RENDERER_URL'] ?? 'app://')) e.preventDefault()
  })
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win?.webContents.toggleDevTools()
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
      win?.webContents.toggleDevTools()
    }
  })

  const saveBounds = (): void => {
    if (!win || win.isDestroyed()) return
    settings.maximized = win.isMaximized()
    if (!win.isMaximized() && !win.isMinimized()) settings.bounds = win.getBounds()
    saveSettingsSoon()
  }
  win.on('resize', saveBounds)
  win.on('move', saveBounds)
  win.on('maximize', () => win?.webContents.send('win:maximized', true))
  win.on('unmaximize', () => win?.webContents.send('win:maximized', false))

  win.on('close', (e) => {
    if (forceClose || !win) return
    e.preventDefault()
    win.webContents.send('app:before-close')
    setTimeout(() => {
      forceClose = true
      win?.close()
    }, 6000)
  })
  win.on('closed', () => {
    win = null
  })

  if (isDev) win.loadURL(process.env['ELECTRON_RENDERER_URL']!).catch(() => undefined)
  else win.loadURL('app://workspace/index.html').catch(() => undefined)
}

function registerAppProtocol(): void {
  const rendererDir = join(__dirname, '../renderer')
  const mime: Record<string, string> = {
    '.wasm': 'application/wasm',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.css': 'text/css',
    '.html': 'text/html'
  }
  protocol.handle('app', async (req) => {
    const url = new URL(req.url)
    let rel = decodeURIComponent(url.pathname)
    if (rel === '/' || rel === '') rel = '/index.html'
    const full = normalize(join(rendererDir, rel))
    if (!full.startsWith(normalize(rendererDir))) return new Response('forbidden', { status: 403 })
    try {
      const res = await net.fetch(pathToFileURL(full).toString())
      const type = mime[extname(full).toLowerCase()]
      if (!type) return res
      const headers = new Headers(res.headers)
      headers.set('content-type', type)
      return new Response(res.body, { status: res.status, headers })
    } catch {
      return new Response('not found', { status: 404 })
    }
  })
}

function toDialogFilters(filters?: FileFilter[]): Electron.FileFilter[] | undefined {
  return filters?.map((f) => ({ name: f.name, extensions: f.extensions }))
}

function addRecent(path: string): void {
  settings.recent = [path, ...settings.recent.filter((p) => p.toLowerCase() !== path.toLowerCase())].slice(0, 20)
  saveSettingsSoon()
}

function reg(args: string[]): Promise<void> {
  return new Promise((resolve) => {
    execFile('reg', args, { windowsHide: true }, () => resolve())
  })
}

const ASSOC: { ext: string; prog: string; label: string }[] = [
  { ext: '.pdf', prog: 'Workspace.Pdf', label: 'PDF' },
  { ext: '.docx', prog: 'Workspace.Word', label: 'Word' },
  { ext: '.xlsx', prog: 'Workspace.Excel', label: 'Excel' },
  { ext: '.csv', prog: 'Workspace.Csv', label: 'CSV' },
  { ext: '.txt', prog: 'Workspace.Text', label: 'Text' },
  { ext: '.md', prog: 'Workspace.Markdown', label: 'Markdown' },
  { ext: '.svg', prog: 'Workspace.Vector', label: 'SVG' }
]

async function registerAssociations(): Promise<{ ok: boolean; reason?: string }> {
  if (!app.isPackaged) return { ok: false, reason: 'dev' }
  const exe = process.execPath
  const cmd = `"${exe}" "%1"`
  const base = 'HKCU\\Software\\Classes'
  await reg(['add', `HKCU\\Software\\${APP_ID}\\Capabilities`, '/v', 'ApplicationName', '/d', 'Workspace', '/f'])
  await reg([
    'add',
    `HKCU\\Software\\${APP_ID}\\Capabilities`,
    '/v',
    'ApplicationDescription',
    '/d',
    'Word, Excel, PDF',
    '/f'
  ])
  await reg(['add', 'HKCU\\Software\\RegisteredApplications', '/v', APP_ID, '/d', `Software\\${APP_ID}\\Capabilities`, '/f'])
  for (const a of ASSOC) {
    const prog = `${base}\\${a.prog}`
    await reg(['add', prog, '/ve', '/d', `Workspace ${a.label}`, '/f'])
    await reg(['add', `${prog}\\DefaultIcon`, '/ve', '/d', `"${exe}",0`, '/f'])
    await reg(['add', `${prog}\\shell\\open\\command`, '/ve', '/d', cmd, '/f'])
    await reg(['add', `${base}\\${a.ext}\\OpenWithProgids`, '/v', a.prog, '/t', 'REG_NONE', '/f'])
    await reg(['add', `HKCU\\Software\\${APP_ID}\\Capabilities\\FileAssociations`, '/v', a.ext, '/d', a.prog, '/f'])
  }
  shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${APP_ID}`).catch(() => undefined)
  return { ok: true }
}

async function unregisterAssociations(): Promise<void> {
  const base = 'HKCU\\Software\\Classes'
  for (const a of ASSOC) {
    await reg(['delete', `${base}\\${a.prog}`, '/f'])
    await reg(['delete', `${base}\\${a.ext}\\OpenWithProgids`, '/v', a.prog, '/f'])
  }
  await reg(['delete', `HKCU\\Software\\${APP_ID}`, '/f'])
  await reg(['delete', 'HKCU\\Software\\RegisteredApplications', '/v', APP_ID, '/f'])
}

function setupIpc(): void {
  ipcMain.handle('dialog:open', async (_e, opts: { filters?: FileFilter[]; multi?: boolean }) => {
    if (!win) return []
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile', ...(opts?.multi ? (['multiSelections'] as const) : [])],
      filters: toDialogFilters(opts?.filters)
    })
    return r.canceled ? [] : r.filePaths
  })
  ipcMain.handle('dialog:save', async (_e, opts: { defaultPath?: string; filters?: FileFilter[] }) => {
    if (!win) return null
    const r = await dialog.showSaveDialog(win, {
      defaultPath: opts?.defaultPath,
      filters: toDialogFilters(opts?.filters)
    })
    return r.canceled ? null : (r.filePath ?? null)
  })
  ipcMain.handle('file:read', async (_e, path: string) => {
    const buf = await fs.readFile(path)
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  })
  ipcMain.handle('file:write', async (_e, path: string, data: Uint8Array | string) => {
    const tmp = `${path}.ws-tmp`
    try {
      await fs.writeFile(tmp, data)
      await fs.rename(tmp, path)
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      throw err
    }
  })
  ipcMain.handle('file:exists', (_e, path: string) => existsSync(path))
  ipcMain.handle('file:stat', async (_e, path: string) => {
    try {
      const s = await fs.stat(path)
      return { size: s.size, mtimeMs: s.mtimeMs }
    } catch {
      return null
    }
  })
  ipcMain.handle('file:reveal', (_e, path: string) => shell.showItemInFolder(path))
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url)
  })

  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:patch', (_e, patch: Partial<Settings>) => {
    settings = { ...settings, ...patch }
    saveSettingsSoon()
    return settings
  })
  ipcMain.handle('recent:add', (_e, path: string) => {
    addRecent(path)
    return settings.recent
  })
  ipcMain.handle('recent:remove', (_e, path: string) => {
    settings.recent = settings.recent.filter((p) => p !== path)
    saveSettingsSoon()
    return settings.recent
  })

  ipcMain.handle('session:get', () => {
    try {
      return JSON.parse(readFileSync(sessionFile(), 'utf8'))
    } catch {
      return null
    }
  })
  ipcMain.handle('session:save', (_e, data: unknown) => {
    mkdirSync(userData(), { recursive: true })
    writeFileSync(sessionFile(), JSON.stringify(data), 'utf8')
  })
  ipcMain.handle('recovery:write', async (_e, id: string, data: Uint8Array | string) => {
    await fs.mkdir(recoveryDir(), { recursive: true })
    await fs.writeFile(join(recoveryDir(), basename(id)), data)
  })
  ipcMain.handle('recovery:read', async (_e, id: string) => {
    try {
      const buf = await fs.readFile(join(recoveryDir(), basename(id)))
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    } catch {
      return null
    }
  })
  ipcMain.handle('recovery:delete', (_e, id: string) => {
    rmSync(join(recoveryDir(), basename(id)), { force: true })
  })

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform
  }))
  ipcMain.handle('app:initial-files', () => {
    const f = pendingFiles.splice(0)
    return f
  })
  ipcMain.on('app:confirm-close', () => {
    forceClose = true
    saveSettingsNow()
    win?.close()
  })
  ipcMain.on('theme:changed', (_e, theme: Settings['theme']) => {
    settings.theme = theme
    saveSettingsSoon()
    if (win && !win.isDestroyed()) {
      const c = themeColors()
      win.setTitleBarOverlay({ color: c.color, symbolColor: c.symbolColor, height: 40 })
      win.setBackgroundColor(c.bg)
    }
  })
  ipcMain.handle('win:isMaximized', () => win?.isMaximized() ?? false)

  ipcMain.handle('assoc:register', () => registerAssociations())
  ipcMain.handle('assoc:unregister', async () => {
    if (app.isPackaged) await unregisterAssociations()
  })

  const withHtmlWindow = async <T>(html: string, run: (w: BrowserWindow) => Promise<T>): Promise<T> => {
    const file = join(app.getPath('temp'), `workspace-print-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`)
    writeFileSync(file, html, 'utf8')
    const tmp = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } })
    try {
      await tmp.loadFile(file)
      return await run(tmp)
    } finally {
      tmp.destroy()
      rmSync(file, { force: true })
    }
  }

  ipcMain.handle('clipboard:write', async (_e, data: { text: string; html?: string }) => {
    const items: Record<string, string> = { 'text/plain': data.text }
    if (data.html) items['text/html'] = data.html
    await clipboard.write([new ClipboardItem(items)])
  })
  ipcMain.handle('clipboard:read', async () => ({ text: await clipboard.readText() }))

  ipcMain.handle('print:pdf', (_e, html: string, opts: Electron.PrintToPDFOptions) =>
    withHtmlWindow(html, async (w) => {
      const buf = await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, ...opts })
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    })
  )

  ipcMain.handle('print:html', (_e, html: string) =>
    withHtmlWindow(
      html,
      (w) =>
        new Promise<boolean>((resolve) => {
          w.webContents.print({ silent: false, printBackground: true }, (ok) => resolve(ok))
        })
    )
  )
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_e, argv) => {
    const files = fileArgs(argv)
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
      if (files.length) win.webContents.send('app:open-files', files)
    } else pendingFiles.push(...files)
  })

  app.whenReady().then(() => {
    app.setAppUserModelId('com.workspace.office')
    loadSettings()
    pendingFiles.push(...fileArgs(process.argv))
    if (!isDev) registerAppProtocol()
    setupIpc()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    saveSettingsNow()
    app.quit()
  })
}
