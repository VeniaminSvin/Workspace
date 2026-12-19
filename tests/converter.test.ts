// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StartPage } from '../src/renderer/shell/startpage'
import { loadSettings } from '../src/renderer/core/state'
import { convert } from '../src/renderer/shell/tools'

vi.mock('../src/renderer/shell/tools', async (original) => ({
  ...await original<typeof import('../src/renderer/shell/tools')>(),
  convert: vi.fn(async () => ({ data: new Uint8Array([1]) }))
}))
let home: StartPage
const openPath=vi.fn(async () => {})
const createNew=vi.fn()
const click=(selector:string)=>home.root.querySelector<HTMLButtonElement>(selector)!.click()
const add=(name:string)=>click('.fm-add[aria-label$="'+name+'"]')

beforeEach(async () => {
  vi.stubGlobal('api', {
    getSettings: async () => ({lang:'ru',recent:['C:/one.pdf','C:/two.csv','C:/three.png']}),
    directory: async () => ({entries:[]}),
    createCopy: vi.fn(async () => {})
  })
  await loadSettings()
  home=new StartPage({openPath,createNew,removeRecent:async()=>{}})
  home.init()
  await Promise.resolve()
})
afterEach(() => {
  home.destroy()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('opens documents normally with the converter present and exits on last removal', () => {
  click('.fm-mode')
  add('one.pdf')
  click('.fm-item')
  expect(openPath).toHaveBeenCalledWith('C:/one.pdf')
  expect(home.snapshot().chosen).toHaveLength(1)
  click('.fm-remove')
  expect(home.snapshot().converterOpen).toBe(false)
  click('.tile-excel')
  expect(createNew).toHaveBeenCalledWith('excel')
})

it('keeps individual formats across tabs and clears the queue on Escape', async () => {
  add('one.pdf')
  add('three.png')
  const select=home.root.querySelector<HTMLSelectElement>('select.fm-format')!
  select.value='webp'
  select.dispatchEvent(new Event('change'))
  const state=home.snapshot()
  expect(home.handleKey(new KeyboardEvent('keydown',{key:'Escape'}))).toBe(true)
  expect(home.snapshot().chosen).toHaveLength(0)
  await home.restore(state)
  expect(home.snapshot().chosen.map(f=>f.format)).toEqual(['docx','webp'])
})

it('converts a mixed batch and returns to the creation tools automatically', async () => {
  add('one.pdf')
  add('two.csv')
  click('.fm-run')
  await vi.waitFor(()=>expect(home.converting).toBe(false))
  expect(vi.mocked(convert).mock.calls.map(([path,format])=>[path,format])).toEqual([
    ['C:/one.pdf','docx'],['C:/two.csv','xlsx']
  ])
  expect(home.snapshot().converterOpen).toBe(false)
  expect(home.root.querySelectorAll('.fm-result')).toHaveLength(2)
})
