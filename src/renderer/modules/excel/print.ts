import type { SheetMeta, Workbook } from './engine'
import { DEFAULT_FONT, DEFAULT_FS, type Style } from './model'

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function css(s: Style, kind: string): string {
  const out: string[] = []
  if (s.ff && s.ff !== DEFAULT_FONT) out.push(`font-family:'${s.ff}'`)
  if (s.fs && s.fs !== DEFAULT_FS) out.push(`font-size:${s.fs}pt`)
  if (s.b) out.push('font-weight:700')
  if (s.i) out.push('font-style:italic')
  const deco = [s.u ? 'underline' : '', s.st ? 'line-through' : ''].filter(Boolean).join(' ')
  if (deco) out.push(`text-decoration:${deco}`)
  if (s.color) out.push(`color:${s.color}`)
  if (s.bg) out.push(`background:${s.bg}`)
  out.push(`text-align:${s.ha ?? (kind === 'n' ? 'right' : kind === 'b' || kind === 'e' ? 'center' : 'left')}`)
  out.push(`vertical-align:${s.va === 'top' ? 'top' : s.va === 'middle' ? 'middle' : 'bottom'}`)
  if (!s.wrap) out.push('white-space:nowrap')
  else out.push('white-space:pre-wrap;word-break:break-word')
  if (s.ind) out.push(`padding-left:${s.ind * 9 + 3}px`)
  const edge = (side: string, b?: { s: string; c: string }): void => {
    if (b) out.push(`border-${side}:${b.s === 'thick' ? 3 : b.s === 'medium' ? 2 : 1}px ${b.s === 'dashed' ? 'dashed' : b.s === 'dotted' || b.s === 'hair' ? 'dotted' : b.s === 'double' ? 'double' : 'solid'} ${b.c}`)
  }
  edge('top', s.bt)
  edge('right', s.br)
  edge('bottom', s.bb)
  edge('left', s.bl)
  return out.join(';')
}

export function buildPrintHtml(wb: Workbook, m: SheetMeta, title: string): { html: string; landscape: boolean } {
  const used = wb.usedRange(m)
  const covered = new Set<number>()
  const anchors = new Map<number, { rs: number; cs: number }>()
  for (const g of m.merges) {
    anchors.set(g.r1 * 20000 + g.c1, { rs: g.r2 - g.r1 + 1, cs: g.c2 - g.c1 + 1 })
    for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) if (r !== g.r1 || c !== g.c1) covered.add(r * 20000 + c)
  }
  const cols: number[] = []
  for (let c = 0; c < used.cols; c++) if (m.cols.size(c)) cols.push(c)
  const width = cols.reduce((a, c) => a + m.cols.size(c), 0)
  const rows: string[] = []
  for (let r = 0; r < used.rows; r++) {
    const rh = m.rows.size(r)
    if (!rh) continue
    const tds: string[] = []
    for (const c of cols) {
      if (covered.has(r * 20000 + c)) continue
      const d = wb.display(m, r, c)
      const st = wb.styleAt(m, r, c)
      const a = anchors.get(r * 20000 + c)
      tds.push(`<td${a ? ` rowspan="${a.rs}" colspan="${a.cs}"` : ''} style="${css(st, d.kind)}">${esc(d.t)}</td>`)
    }
    rows.push(`<tr style="height:${rh * 0.75}pt">${tds.join('')}</tr>`)
  }
  const colgroup = cols.map((c) => `<col style="width:${m.cols.size(c)}px">`).join('')
  const landscape = width > 700
  const scale = Math.min(1, (landscape ? 1040 : 730) / Math.max(1, width))
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 10mm }
body { margin: 0; font: ${DEFAULT_FS}pt '${DEFAULT_FONT}', 'Segoe UI', Arial, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact }
table { border-collapse: collapse; table-layout: fixed; width: ${width}px; zoom: ${scale.toFixed(3)} }
td { padding: 0 3px; overflow: hidden; border: 1px solid #d0d0d0 }
</style></head><body><table>${colgroup}${rows.join('')}</table></body></html>`
  return { html, landscape }
}
