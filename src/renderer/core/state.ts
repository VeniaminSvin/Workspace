import type { Settings } from '../../shared/types'
import { setLang } from './i18n'

let settings: Settings
const listeners = new Set<(s: Settings, changed: (keyof Settings)[]) => void>()
let sysQuery: MediaQueryList | null = null

export async function loadSettings(): Promise<Settings> {
  settings = await window.api.getSettings()
  return settings
}

export function getSettings(): Settings {
  return settings
}

export function onSettings(cb: (s: Settings, changed: (keyof Settings)[]) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export async function patchSettings(patch: Partial<Settings>, local = true): Promise<void> {
  settings = { ...settings, ...patch }
  if(local) window.api.patchSettings(patch)
  const keys = Object.keys(patch) as (keyof Settings)[]
  if (keys.includes('lang')) setLang(settings.lang)
  if (keys.includes('theme')) applyTheme()
  if (keys.includes('hints')) document.body.classList.toggle('hints-on', settings.hints)
  for (const cb of listeners) cb(settings, keys)
}

export function setRecentLocal(recent: string[]): void {
  settings = { ...settings, recent }
}

export function effectiveTheme(): 'light' | 'dark' {
  if (settings.theme === 'system') return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  return settings.theme
}

export function applyTheme(): void {
  document.documentElement.dataset.theme = effectiveTheme()
  window.api.themeChanged(settings.theme)
  if (!sysQuery) {
    sysQuery = window.matchMedia('(prefers-color-scheme: dark)')
    sysQuery.addEventListener('change', () => {
      if (settings.theme === 'system') {
        document.documentElement.dataset.theme = effectiveTheme()
        window.api.themeChanged('system')
        for (const cb of listeners) cb(settings, ['theme'])
      }
    })
  }
}

export function applyInitial(): void {
  setLang(settings.lang)
  applyTheme()
  document.body.classList.toggle('hints-on', settings.hints)
}
