// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../src/renderer/locales/shell'
import { App } from '../src/renderer/shell/app'
import { loadSettings } from '../src/renderer/core/state'
import { EXT_KIND } from '../src/shared/types'

let app: App
const transfer = vi.fn()
const click = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.click()
beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('api', {
    getSettings: async () => ({theme:'light', lang:'ru', recent:[], hints:false}),
    readFile: async () => new TextEncoder().encode('test'),
    addRecent: async () => [], saveSession: vi.fn(), transfer
  })
  document.body.innerHTML='<div id="app"></div><div id="toast-root"></div>'
  await loadSettings()
  app = new App(document.getElementById('app')!)
  await app.openPath('one.txt')
  await app.openPath('two.md')
})
afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('pins the active tab and restores a closed file with Ctrl+Shift+T', async () => {
  document.querySelector('.tab.focused')!.dispatchEvent(new MouseEvent('contextmenu'))
  click('.ctx-menu .ctx-item')
  expect(document.querySelector('.tab')!.getAttribute('data-pinned')).toBe('true')
  expect(document.querySelector('.tab-title')!.textContent).toBe('two.md')
  click('.tab.focused .tab-close')
  expect(document.querySelectorAll('.tab')).toHaveLength(1)
  window.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,shiftKey:true,code:'KeyT'}))
  await vi.advanceTimersByTimeAsync(10)
  expect(document.querySelector('.tab.focused .tab-title')!.textContent).toBe('two.md')
  expect(document.querySelector('.tab.focused')!.getAttribute('data-pinned')).toBe('true')
})

it('keeps unsaved text in the source when transfer fails', async () => {
  const text = document.querySelector<HTMLTextAreaElement>('.doc:not([hidden]) textarea')!
  text.value='draft'
  text.dispatchEvent(new Event('input'))
  transfer.mockResolvedValue(false)
  document.querySelector('.tab.focused')!.dispatchEvent(new MouseEvent('contextmenu'))
  click('.ctx-menu .ctx-item:nth-child(2)')
  await vi.advanceTimersByTimeAsync(5)
  expect(transfer).toHaveBeenCalledWith(expect.objectContaining({dirty:true,path:'two.md'}),0)
  expect(new TextDecoder().decode(transfer.mock.calls[0][0].data)).toBe('draft')
  expect(document.querySelectorAll('.tab')).toHaveLength(2)
  expect(text.isConnected).toBe(true)
})

it('keeps raster images available for conversion only', async () => {
  const { targets } = await import('../src/renderer/shell/tools')
  for (const ext of ['png','jpg','jpeg','webp']) {
    expect(EXT_KIND[ext]).toBeUndefined()
    expect(targets('file.'+ext)).toHaveLength(2)
  }
  expect(targets('Отчёт.PDF')).toEqual(['docx'])
  expect(targets('Report.docx')).toEqual(['pdf'])
  expect(targets('budget.xls')).toEqual(['xlsx','csv'])
  expect(EXT_KIND.svg).toBe('vector')
})
