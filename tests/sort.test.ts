// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { StartPage } from '../src/renderer/shell/startpage'
import { loadSettings } from '../src/renderer/core/state'

it('sorts the entire folder, keeps folders first and remembers the selected order', async () => {
  const entries = Array.from({length:105},(_,i)=>({
    name:i+'.txt', path:'C:/'+i+'.txt',folder:false,modified:i
  }))
  vi.stubGlobal('api',{
    getSettings:async()=>({lang:'ru',recent:[]}),
    directory:async(path:string)=>({path,parent:'',entries:path?[
      ...entries,{name:'folder',path:'C:/folder',folder:true},
      {name:'hidden.csv',path:'C:/hidden.csv',folder:false}
    ]:[]})
  })
  await loadSettings()
  const open=async()=>{
    const page=new StartPage({createNew:vi.fn(),openPath:vi.fn(),removeRecent:vi.fn()})
    page.init()
    await page.restore({...page.snapshot(),location:'C:/'})
    return page
  }
  let page=await open()
  const sort=(field:string)=>page.root.querySelector<HTMLButtonElement>('[data-field="'+field+'"]')!.click()
  const first=()=>Array.from(page.root.querySelectorAll('.fm-filename')).slice(0,3).map(n=>n.textContent)
  sort('modified')
  expect(first()).toEqual(['folder','104.txt','103.txt'])
  page.destroy()
  page=await open()
  expect(first()).toEqual(['folder','104.txt','103.txt'])
  sort('modified')
  expect(first()).toEqual(['folder','0.txt','1.txt'])
  sort('type')
  expect(first()[1]).toBe('hidden.csv')
  sort('name')
  expect(first()[1]).toBe('0.txt')
  page.destroy()
  localStorage.removeItem('folder-sort')
  vi.unstubAllGlobals()
})
