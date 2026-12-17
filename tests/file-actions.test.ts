// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '../src/renderer/locales/shell'
import { setLang } from '../src/renderer/core/i18n'
import { loadSettings } from '../src/renderer/core/state'
import { App } from '../src/renderer/shell/app'

const writeFile = vi.fn()
const saveDialog = vi.fn()
let app: App
let area: HTMLTextAreaElement
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const state = () => document.querySelector<HTMLElement>('.save-group')!.dataset.state

function type(value: string): void {
  area.value = value
  area.dispatchEvent(new Event('input'))
}

beforeEach(async () => {
  vi.stubGlobal('api', {
    getSettings: async () => ({ theme: 'light', hints: false, recent: [] }),
    addRecent: async () => [], saveSession: vi.fn(), writeFile, saveDialog
  })
  await loadSettings()
  document.body.innerHTML = '<div id="app"></div><div id="toast-root"></div>'
  app = new App(document.getElementById('app')!)
  await app.createNew('text')
  area = document.querySelector('textarea')!
  vi.useFakeTimers()
})
afterEach(() => {
  setLang('ru')
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('saves, translates the status and saves a copy from the dropdown', async () => {
  saveDialog.mockResolvedValueOnce('a.txt').mockResolvedValueOnce('b.md')
  type('first')
  button('.save-main').click()
  expect(state()).toBe('saving')
  expect(button('.save-arrow').disabled).toBe(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(writeFile).toHaveBeenCalledWith('a.txt', 'first')
  expect(state()).toBe('saved')
  setLang('en')
  expect(button('.save-main').textContent).toBe('Saved')
  type('second')
  expect(button('.save-main').textContent).toBe('Save')
  button('.save-group .ctx-item').click()
  await vi.advanceTimersByTimeAsync(0)
  expect(writeFile).toHaveBeenLastCalledWith('b.md', 'second')
  expect(state()).toBe('saved')
})

it('keeps unsaved changes on cancellation and write errors', async () => {
  type('pending')
  saveDialog.mockResolvedValueOnce(null).mockResolvedValueOnce('x.txt')
  expect(await app.save()).toBe(false)
  expect(writeFile).not.toHaveBeenCalled()
  writeFile.mockRejectedValueOnce(new Error('disk full'))
  expect(await app.save()).toBe(false)
  expect(state()).toBe('save')
  expect(button('.save-main').disabled).toBe(false)
  expect(document.querySelector('.tab-dirty')).not.toBeNull()
})

it('keeps edits made during a write and prevents concurrent saves', async () => {
  type('before')
  saveDialog.mockResolvedValueOnce('x.txt')
  writeFile.mockImplementationOnce(() => type('after'))
  const pending = app.save()
  expect(await app.save()).toBe(false)
  expect(await pending).toBe(false)
  expect(state()).toBe('save')
  expect(document.querySelector('.tab-dirty')).not.toBeNull()
  expect(await app.save()).toBe(true)
  expect(writeFile.mock.calls).toEqual([['x.txt', 'before'], ['x.txt', 'after']])
  expect(saveDialog).toHaveBeenCalledTimes(1)
})
