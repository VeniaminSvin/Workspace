import { screen, app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, net, protocol, shell, nativeTheme } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { dirname, extname, join, normalize, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SUPPORTED_EXTS, type Directory, type Transfer, type SessionData, type FileFilter, type Settings } from '../shared/types'

const isDev = !app.isPackaged && !!process.env['ELECTRON_RENDERER_URL']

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
const windows = new Set<BrowserWindow>()
const sessions = new Map<number,SessionData>()
const ready = new Set<number>()
const closing = new Set<number>()
let sequence = 0
const transfers = new Map<number,{target:BrowserWindow; send:()=>void; finish:(ok:boolean)=>void}>()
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

function createWindow(extra=false): BrowserWindow {
  const colors = themeColors()
  const b = extra ? undefined : settings.bounds
  const point=screen.getCursorScreenPoint()
  const area=screen.getDisplayNearestPoint(point).workArea
  const win = new BrowserWindow({
    width: extra ? Math.min(1050,area.width) : b?.width ?? 1320,
    height: extra ? Math.min(720,area.height) : b?.height ?? 840,
    x: extra ? Math.max(area.x,Math.min(point.x-100,area.x+area.width-1050)) : b?.x,
    y: extra ? Math.max(area.y,Math.min(point.y-20,area.y+area.height-720)) : b?.y,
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
  windows.add(win)
  const id=win.id
  win.setMenuBarVisibility(false)
  if (!extra && settings.maximized) win.maximize()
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
    if (extra || win.isDestroyed()) return
    settings.maximized = win.isMaximized()
    if (!win.isMaximized() && !win.isMinimized()) settings.bounds = win.getBounds()
    saveSettingsSoon()
  }
  win.on('resize', saveBounds)
  win.on('move', saveBounds)
  win.on('maximize', () => win?.webContents.send('win:maximized', true))
  win.on('unmaximize', () => win?.webContents.send('win:maximized', false))

  win.on('close', (e) => {
    if (closing.has(id)) return
    if(win.webContents.isCrashed())return
    e.preventDefault()
    win.webContents.send('app:before-close')
  })
  win.on('closed',()=>{
    windows.delete(win)
    ready.delete(id)
    for(const w of windows)w.webContents.send('tabs:count',windows.size)
    closing.delete(id)
    for(const job of transfers.values()) if(job.target===win) job.finish(false)
    if(windows.size){
      const session=sessions.get(id)
      if(session) session.docs=session.docs.filter(d=>d.dirty && d.hasRecovery)
      flushSessions()
    }
    resetPrimary()
  })

  if (isDev) win.loadURL(process.env['ELECTRON_RENDERER_URL']!).catch(() => undefined)
  else win.loadURL('app://workspace/index.html').catch(() => undefined)
  return win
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

async function changeAssociations(action: 'register' | 'remove' | 'status', formats:string[]=[]): Promise<string[]> {
  if (!app.isPackaged || process.platform !== 'win32') throw new Error('Windows build required')
  const helper = join(process.resourcesPath, 'WorkspaceAssociations.exe')
  const { stdout } = await promisify(execFile)(helper, [action,...formats], { windowsHide: true })
  if (action === 'register') {
    await shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${encodeURIComponent(stdout.trim())}`)
  }
  return stdout.trim().split(/\s+/).filter(ext=>SUPPORTED_EXTS.includes(ext))
}

function resetPrimary(){
  win=windows.values().next().value ?? null
}

function flushSessions(){
  const all=[...sessions.values()]
  const first=all.find(s=>s.docs.length)
  if(!first)return writeFileSync(sessionFile(),JSON.stringify({docs:[],active:[null,null],split:false}))
  const docs=all.flatMap(s=>s===first?s.docs:s.docs.map(d=>({...d,pane:0})))
  writeFileSync(sessionFile(),JSON.stringify({...first,docs}))
}

function setupIpc(): void {
  ipcMain.handle('browse',async (_,path:string):Promise<Directory>=>{
    if(!path){
      const entries=['desktop','documents','downloads','pictures'].map(key=>{
        const dir=app.getPath(key as 'desktop')
        const names:Record<string,string>={desktop:'Рабочий стол',documents:'Документы',downloads:'Загрузки',pictures:'Изображения'}
        return {name:settings.lang==='ru'?names[key]:basename(dir),path:dir,folder:true}
      })
      for(const drive of 'CDEFGHIJKLMNOPQRSTUVWXYZAB'){
        const root=drive+':\\'
        if(await fs.access(root).then(()=>true,()=>false)) entries.push({name:root,path:root,folder:true})
      }
      return {path:'',parent:'',entries}
    }
    const items=await fs.readdir(path,{withFileTypes:true})
    const entries:Directory["entries"]=items.map(f=>({name:f.name,path:join(path,f.name),folder:f.isDirectory()}))
    // Limit outstanding metadata reads, especially on network drives.
    let index=0
    await Promise.all(Array.from({length:Math.min(12,entries.length)},async()=>{
      while(index<entries.length){
        const entry=entries[index++]
        try{entry.modified=(await fs.stat(entry.path)).mtimeMs}
        catch{ /* Keep inaccessible entries visible with an unknown date. */ }
      }
    }))
    return {path,parent:dirname(path)===path?'':dirname(path),entries}
  })
  ipcMain.handle('folder',async e=>(await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender)!,{properties:['openDirectory','createDirectory']})).filePaths[0])
  ipcMain.handle('copy:new',(_,path:string,data:Uint8Array|string)=>fs.writeFile(path,data,{flag:'wx'}))
  ipcMain.handle('updates',async ()=>{
    const r=await net.fetch('https://api.github.com/repos/VeniaminSvin/Workspace/releases/latest',{signal:AbortSignal.timeout(15000)})
    if(!r.ok) throw Error(String(r.status))
    const tag=(await r.json() as {tag_name:string}).tag_name
    if(!/^v\d+\.\d+\.\d+$/.test(tag)) throw Error('version')
    return tag.slice(1)
  })
  ipcMain.on('tabs:close-empty',e=>{
    const w=BrowserWindow.fromWebContents(e.sender)
    if(w&&windows.size>1&&!sessions.get(w.id)?.docs.length)w.close()
  })
  ipcMain.handle('tabs:destination',(e,x:number,y:number)=>{
    const source=BrowserWindow.fromWebContents(e.sender)!
    const bounds=source.getContentBounds()
    const scale=source.webContents.getZoomFactor()
    const sx=bounds.x+x*scale, sy=bounds.y+y*scale
    const outside=sx<bounds.x||sx>=bounds.x+bounds.width||sy<bounds.y||sy>=bounds.y+bounds.height
    const others=[...windows].reverse().filter(w=>w!==source&&!w.isDestroyed()&&!w.isMinimized())
    // A window title bar belongs to Windows and may never receive an HTML drop.
    for(const w of others){
      const b=w.getContentBounds()
      const left=(sx-b.x)/w.webContents.getZoomFactor()
      if(sx>=b.x && sx<b.x+b.width && sy>=b.y-7 && sy<b.y+(outside?b.height:46)){
        return {id:w.id,left}
      }
    }
    return {id:0,left:0}
  })
  ipcMain.handle('files:star',(e,path:string)=>{
    const current=settings.starred??[]
    const same=(s:string)=>s.toLowerCase()===path.toLowerCase()
    const starred=current.some(same)?current.filter(s=>!same(s)):[path,...current]
    settings.starred=starred
    saveSettingsNow()
    for(const w of windows)if(w.webContents!==e.sender)w.webContents.send('settings:sync',{starred})
    return starred
  })
  ipcMain.on('tabs:ready',e=>{
    const w=BrowserWindow.fromWebContents(e.sender)!
    ready.add(w.id)
    for(const window of windows)window.webContents.send('tabs:count',windows.size)
    for(const job of transfers.values())if(job.target===w)job.send()
  })
  ipcMain.on('tabs:received',(e,token:number,ok:boolean)=>{
    const job=transfers.get(token)
    if(job?.target.webContents===e.sender)job.finish(ok)
  })
  ipcMain.handle('tabs:move',async(e,data:Transfer,id:number)=>{
    const source=BrowserWindow.fromWebContents(e.sender)!
    const target=id===-1?[...windows].find(w=>w!==source&&!w.isDestroyed()):id?BrowserWindow.fromId(id):createWindow(true)
    if(!target||target===source||!windows.has(target))return false
    const token=++sequence
    return new Promise<boolean>(resolve=>{
      const finish=(ok:boolean)=>{
        clearTimeout(timer)
        transfers.delete(token)
        if(ok&&!target.isDestroyed()){
          if(target.isMinimized())target.restore()
          target.focus()
        }
        resolve(ok)
      }
      const timer=setTimeout(()=>finish(false),60000)
      const send=()=>target.webContents.send('tabs:receive',{token,data})
      transfers.set(token,{target,finish,send})
      if(ready.has(target.id))send()
    })
  })
  ipcMain.handle('dialog:open', async (_e, opts: { filters?: FileFilter[]; multi?: boolean }) => {
    const win=BrowserWindow.fromWebContents(_e.sender)
    if (!win) return []
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile', ...(opts?.multi ? (['multiSelections'] as const) : [])],
      filters: toDialogFilters(opts?.filters)
    })
    return r.canceled ? [] : r.filePaths
  })
  ipcMain.handle('dialog:save', async (_e, opts: { defaultPath?: string; filters?: FileFilter[] }) => {
    const win=BrowserWindow.fromWebContents(_e.sender)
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
    for(const w of windows) if(w.webContents!==_e.sender) w.webContents.send('settings:sync',patch)
    saveSettingsSoon()
    return settings
  })
  ipcMain.handle('recent:add', (_e, path: string) => {
    addRecent(path)
    for(const w of windows)if(w.webContents!==_e.sender)w.webContents.send('settings:sync',{recent:settings.recent})
    return settings.recent
  })
  ipcMain.handle('recent:remove', (_e, path: string) => {
    settings.recent = settings.recent.filter((p) => p !== path)
    for(const w of windows)if(w.webContents!==_e.sender)w.webContents.send('settings:sync',{recent:settings.recent})
    saveSettingsSoon()
    return settings.recent
  })

  ipcMain.handle('session:get', e => {
    if(e.sender!==win?.webContents || sessions.size)return null
    try {
      return JSON.parse(readFileSync(sessionFile(), 'utf8'))
    } catch {
      return null
    }
  })
  ipcMain.handle('session:save', (_e, data: SessionData) => {
    mkdirSync(userData(), { recursive: true })
    const w=BrowserWindow.fromWebContents(_e.sender)
    if(w){sessions.set(w.id,data);flushSessions()}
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
    portable: app.isPackaged && !existsSync(join(process.resourcesPath, '..', 'uninstall', 'unins000.dat')),
    platform: process.platform
  }))
  ipcMain.handle('app:initial-files', e => {
    if(e.sender!==win?.webContents)return []
    const f = pendingFiles.splice(0)
    return f
  })
  ipcMain.on('app:confirm-close', e => {
    const win=BrowserWindow.fromWebContents(e.sender)
    if(!win)return
    closing.add(win.id)
    saveSettingsNow()
    win?.close()
  })
  ipcMain.on('theme:changed', (_e, theme: Settings['theme']) => {
    settings.theme = theme
    saveSettingsSoon()
    for (const win of windows) {
      const c = themeColors()
      win.setTitleBarOverlay({ color: c.color, symbolColor: c.symbolColor, height: 40 })
      win.setBackgroundColor(c.bg)
    }
  })
  ipcMain.handle('win:isMaximized', () => win?.isMaximized() ?? false)

  ipcMain.handle('assoc:status', () => changeAssociations('status'))
  ipcMain.handle('assoc:register', (_, formats:string[]) => {
    if(!Array.isArray(formats)||!formats.length||!formats.every(ext=>SUPPORTED_EXTS.includes(ext)))throw Error('Unsupported file type')
    return changeAssociations('register',[...new Set(formats)])
  })
  ipcMain.handle('assoc:unregister', () => changeAssociations('remove'))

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
    win=createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) win=createWindow()
    })
  })

  app.on('window-all-closed', () => {
    saveSettingsNow()
    app.quit()
  })
}
