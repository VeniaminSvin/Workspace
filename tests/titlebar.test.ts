// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import '../src/renderer/locales/shell'
import { getSettings, loadSettings } from '../src/renderer/core/state'
import { App } from '../src/renderer/shell/app'

it('keeps the window grip and new tab button outside the scrolling tabs, with preferences in Settings', async () => {
  vi.stubGlobal('api', {
    getSettings: async () => ({ lang: 'ru', theme: 'dark', hints: false, recent: [] }),
    appInfo: async () => ({ version: 'test' }), patchSettings: vi.fn(), themeChanged: vi.fn()
  })
  vi.stubGlobal('matchMedia', () => ({ addEventListener: vi.fn() }))
  try {
    await loadSettings()
    document.body.innerHTML = '<div id="app"></div><div id="overlay-root"></div>'
    new App(document.getElementById('app')!)
    expect(document.querySelector('#titlebar > .tab-plus + #window-grip + .top-btn')).toBeTruthy()
    expect(document.querySelectorAll('#titlebar > .top-btn')).toHaveLength(1)
    document.querySelector<HTMLButtonElement>('.top-btn')!.click()
    await vi.waitFor(() => expect(document.querySelector('.settings')).toBeTruthy())
    const rows = document.querySelectorAll('.settings .set-row')
    rows[0].querySelectorAll('button')[1].click()
    rows[1].querySelector('button')!.click()
    rows[2].querySelector('button')!.click()
    expect(getSettings()).toMatchObject({ lang: 'en', theme: 'light', hints: true })
    expect(document.querySelector('.modal-title')!.textContent).toBe('Settings')
    expect(document.querySelector('.top-btn')!.getAttribute('aria-label')).toBe('Settings')
  } finally {
    vi.unstubAllGlobals()
  }
})
