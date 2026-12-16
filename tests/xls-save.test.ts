// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { loadSettings } from '../src/renderer/core/state'
import { ExcelEditor } from '../src/renderer/modules/excel/excel-editor'
import { App } from '../src/renderer/shell/app'
import { Doc } from '../src/renderer/shell/doc'

it('offers an XLSX copy on Save and never writes over the original XLS', async () => {
  const source = 'C:\\Reports\\Продажи.XLS'
  const saveDialog = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(source)
  const writeFile = vi.fn()
  vi.stubGlobal('api', { getSettings: async () => ({ theme: 'light', hints: false }), saveDialog, writeFile })
  try {
    await loadSettings()
    document.body.innerHTML = '<div id="app"></div><div id="toast-root"></div>'
    const app = new App(document.getElementById('app')!)
    const doc = new Doc('test', 'excel', source)
    doc.editor = new ExcelEditor()
    doc.dirty = true
    expect(await app.save(doc)).toBe(false)
    expect(saveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'C:\\Reports\\Продажи.xlsx' }))
    expect(await app.save(doc)).toBe(false)
    expect(writeFile).not.toHaveBeenCalled()
    expect(doc.path).toBe(source)
    expect(doc.dirty).toBe(true)
  } finally {
    vi.unstubAllGlobals()
  }
})
