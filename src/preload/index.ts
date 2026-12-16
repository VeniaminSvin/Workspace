import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { FileFilter, SessionData, Settings } from '../shared/types'

type Listener<T> = (payload: T) => void

function on<T>(channel: string, cb: Listener<T>): () => void {
  const handler = (_e: unknown, payload: T): void => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  openDialog: (opts: { filters?: FileFilter[]; multi?: boolean }): Promise<string[]> =>
    ipcRenderer.invoke('dialog:open', opts),
  saveDialog: (opts: { defaultPath?: string; filters?: FileFilter[] }): Promise<string | null> =>
    ipcRenderer.invoke('dialog:save', opts),
  readFile: (path: string): Promise<Uint8Array> => ipcRenderer.invoke('file:read', path),
  writeFile: (path: string, data: Uint8Array | string): Promise<void> => ipcRenderer.invoke('file:write', path, data),
  exists: (path: string): Promise<boolean> => ipcRenderer.invoke('file:exists', path),
  stat: (path: string): Promise<{ size: number; mtimeMs: number } | null> => ipcRenderer.invoke('file:stat', path),
  reveal: (path: string): Promise<void> => ipcRenderer.invoke('file:reveal', path),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  patchSettings: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:patch', patch),
  addRecent: (path: string): Promise<string[]> => ipcRenderer.invoke('recent:add', path),
  removeRecent: (path: string): Promise<string[]> => ipcRenderer.invoke('recent:remove', path),
  themeChanged: (theme: Settings['theme']): void => ipcRenderer.send('theme:changed', theme),

  getSession: (): Promise<SessionData | null> => ipcRenderer.invoke('session:get'),
  saveSession: (data: SessionData): Promise<void> => ipcRenderer.invoke('session:save', data),
  writeRecovery: (id: string, data: Uint8Array | string): Promise<void> =>
    ipcRenderer.invoke('recovery:write', id, data),
  readRecovery: (id: string): Promise<Uint8Array | null> => ipcRenderer.invoke('recovery:read', id),
  deleteRecovery: (id: string): Promise<void> => ipcRenderer.invoke('recovery:delete', id),

  appInfo: (): Promise<{ version: string; packaged: boolean; platform: string }> => ipcRenderer.invoke('app:info'),
  initialFiles: (): Promise<string[]> => ipcRenderer.invoke('app:initial-files'),
  confirmClose: (): void => ipcRenderer.send('app:confirm-close'),
  registerAssociations: (): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke('assoc:register'),
  unregisterAssociations: (): Promise<void> => ipcRenderer.invoke('assoc:unregister'),
  printToPdf: (html: string, opts?: Record<string, unknown>): Promise<Uint8Array> =>
    ipcRenderer.invoke('print:pdf', html, opts ?? {}),
  printHtml: (html: string): Promise<boolean> => ipcRenderer.invoke('print:html', html),
  writeClipboard: (data: { text: string; html?: string }): Promise<void> => ipcRenderer.invoke('clipboard:write', data),
  readClipboard: (): Promise<{ text: string }> => ipcRenderer.invoke('clipboard:read'),

  onBeforeClose: (cb: () => void): (() => void) => on<void>('app:before-close', cb),
  onOpenFiles: (cb: (files: string[]) => void): (() => void) => on<string[]>('app:open-files', cb)
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
