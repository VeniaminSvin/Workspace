import type { Editor } from '@tiptap/core'
import { DOMSerializer } from '@tiptap/pm/model'
import wordCss from '../../styles/word.css?raw'
import { collectHeadings, buildTocElement } from './ext/toc'
import { escapeHtml, pageDims, type HeaderFooter, type PageSetup } from './model'

function typographyCss(): string {
  const start = wordCss.indexOf('/* ───────── document typography')
  const end = wordCss.indexOf('/* ───────── dialogs')
  return wordCss.slice(Math.max(0,start), end > start ? end : undefined)
}

function hfTemplate(hf: HeaderFooter, setup: PageSetup): string {
  const fill = (s: string): string => escapeHtml(s).replace(/\{page\}/g, '<span class="pageNumber"></span>').replace(/\{pages\}/g, '<span class="totalPages"></span>')
  const pad = `padding:0 ${setup.margins.right}mm 0 ${setup.margins.left}mm`
  return `<div style="font-family:Calibri,'Segoe UI',sans-serif;font-size:9px;color:#666;width:100%;display:flex;${pad}"><span style="flex:1;text-align:left">${fill(hf.left)}</span><span style="flex:1;text-align:center">${fill(hf.center)}</span><span style="flex:1;text-align:right">${fill(hf.right)}</span></div>`
}

function hasText(hf: HeaderFooter): boolean {
  return !!(hf.left || hf.center || hf.right)
}

export interface PrintOptions {
  headingPages: number[]
  tocTitle: string
  title: string
}

export function buildPrintHtml(editor: Editor, setup: PageSetup, opts: PrintOptions): string {
  const { w, h } = pageDims(setup)
  const m = setup.margins
  const serializer = DOMSerializer.fromSchema(editor.schema)
  const frag = serializer.serializeFragment(editor.state.doc.content)
  const body = document.createElement('div')
  body.className = 'ws-doc'
  body.append(frag)

  body.querySelectorAll<HTMLElement>('div[data-toc]').forEach((el) => {
    const entries = collectHeadings(editor.state.doc, 3, opts.headingPages)
    el.replaceWith(buildTocElement(entries, opts.tocTitle))
  })

  const notes: string[] = []
  editor.state.doc.descendants((n) => {
    if (n.type.name === 'footnote') notes.push(String(n.attrs.text ?? ''))
    return true
  })
  if (notes.length) {
    const list = document.createElement('div')
    list.className = 'fn-list'
    notes.forEach((text, i) => {
      const row = document.createElement('div')
      row.className = 'fn-item'
      const sup = document.createElement('sup')
      sup.textContent = String(i + 1)
      row.append(sup, document.createTextNode(' ' + text))
      list.append(row)
    })
    body.append(list)
  }

  const css = `
${typographyCss()}
@page { size: ${w}mm ${h}mm; margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm; }
html, body { margin: 0; padding: 0; background: #fff; }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.ws-doc { min-height: 0; }
.ws-doc td[data-nb], .ws-doc th[data-nb] { border: 0; }
.ws-doc .page-break { height: 0; margin: 0; border: 0; break-after: page; }
.ws-doc .page-break::after { content: none; }
.ws-doc h1, .ws-doc h2, .ws-doc h3, .ws-doc h4, .ws-doc h5, .ws-doc h6 { break-after: avoid; }
.ws-doc p { orphans: 2; widows: 2; }
.ws-doc tr, .ws-doc img { break-inside: avoid; }
.ws-doc a { color: #0563c1; }`

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escapeHtml(opts.title)}</title><style>${css}</style></head><body>${body.outerHTML}</body></html>`
}

export function pdfOptions(setup: PageSetup): Record<string, unknown> {
  const header = hasText(setup.header)
  const footer = hasText(setup.footer)
  const o: Record<string, unknown> = { printBackground: true, preferCSSPageSize: true }
  if (header || footer) {
    o.displayHeaderFooter = true
    o.headerTemplate = header ? hfTemplate(setup.header, setup) : '<span></span>'
    o.footerTemplate = footer ? hfTemplate(setup.footer, setup) : '<span></span>'
  }
  return o
}
