import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import 'pdfjs-dist/web/pdf_viewer.css'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const assets = new URL('./pdfjs/', document.baseURI).href

export { pdfjs }
export const CSS_UNITS = 96 / 72

export class PdfPasswordCancelled extends Error {
  constructor() {
    super('password cancelled')
  }
}

export async function openPdf(
  data: Uint8Array,
  askPassword: (wrong: boolean) => Promise<string | null>
): Promise<PDFDocumentProxy> {
  const task = pdfjs.getDocument({
    data: data.slice(),
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
    useSystemFonts: true
  })
  task.onPassword = (update: (pw: string) => void, reason: number) => {
    void askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then((pw) => {
      if (pw === null) void task.destroy()
      else update(pw)
    })
  }
  try {
    return await task.promise
  } catch (e) {
    if (e && (e as { name?: string }).name === 'PasswordException') throw new PdfPasswordCancelled()
    throw e
  }
}
