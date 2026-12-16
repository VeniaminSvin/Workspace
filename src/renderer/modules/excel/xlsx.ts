import ExcelJS from 'exceljs'
import { t } from '../../core/i18n'
import {
  Workbook,
  parseDelimited,
  DEFAULT_COL_W,
  DEFAULT_ROW_H,
  type CfRule,
  type Raw,
  type SheetMeta
} from './engine'
import { DetailedCellError, type RawCellContent } from 'hyperformula'
import { addCharts, readCharts } from './chart-xml'
import { MAX_COLS, MAX_ROWS, ck, colName, dateToSerialFull, normalizeFormula, parseInput, parseRange, rangeStr, unkey, type Border, type Rect, type Style } from './model'

// ───────────── цвета ─────────────

const THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72']
const INDEXED = ['000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF']

function applyTint(hex: string, tint: number): string {
  const n = parseInt(hex, 16)
  let r = (n >> 16) & 255
  let g = (n >> 8) & 255
  let b = n & 255
  const mx = Math.max(r, g, b) / 255
  const mn = Math.min(r, g, b) / 255
  let l = (mx + mn) / 2
  let h = 0
  let s = 0
  if (mx !== mn) {
    const d = mx - mn
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
    const rr = r / 255
    const gg = g / 255
    const bb = b / 255
    if (mx === rr) h = (gg - bb) / d + (gg < bb ? 6 : 0)
    else if (mx === gg) h = (bb - rr) / d + 2
    else h = (rr - gg) / d + 4
    h /= 6
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint
  const f = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  if (s === 0) r = g = b = Math.round(l * 255)
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    r = Math.round(f(p, q, h + 1 / 3) * 255)
    g = Math.round(f(p, q, h) * 255)
    b = Math.round(f(p, q, h - 1 / 3) * 255)
  }
  return [r, g, b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

function colorOf(c: Partial<ExcelJS.Color> | undefined): string | undefined {
  if (!c) return undefined
  const any = c as { argb?: string; theme?: number; tint?: number; indexed?: number }
  if (any.argb) return `#${any.argb.slice(-6).toLowerCase()}`
  if (any.theme !== undefined) {
    const base = THEME[any.theme] ?? '000000'
    return `#${any.tint ? applyTint(base, any.tint) : base.toLowerCase()}`
  }
  if (any.indexed !== undefined) return `#${(INDEXED[any.indexed % 8] ?? '000000').toLowerCase()}`
  return undefined
}

const argb = (c: string | undefined): { argb: string } | undefined => (c ? { argb: `FF${c.replace('#', '').toUpperCase()}` } : undefined)

// ───────────── стиль ─────────────

const BORDER_STYLES = ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'hair'] as const

function borderIn(b: Partial<ExcelJS.Border> | undefined): Border | undefined {
  if (!b?.style) return undefined
  const s = BORDER_STYLES.find((x) => x === b.style) ?? (b.style === 'mediumDashed' ? 'dashed' : 'thin')
  return { s, c: colorOf(b.color) ?? '#000000' }
}

function styleIn(cell: ExcelJS.Style, dateFallback: boolean): Style {
  const s: Style = {}
  const f = cell.font
  if (f) {
    if (f.name && f.name !== 'Calibri') s.ff = f.name
    if (f.size && f.size !== 11) s.fs = f.size
    if (f.bold) s.b = 1
    if (f.italic) s.i = 1
    if (f.underline) s.u = 1
    if (f.strike) s.st = 1
    const c = colorOf(f.color)
    if (c && c !== '#000000') s.color = c
  }
  const fill = cell.fill as ExcelJS.FillPattern | undefined
  if (fill?.type === 'pattern' && fill.pattern === 'solid') s.bg = colorOf(fill.fgColor)
  const a = cell.alignment
  if (a) {
    if (a.horizontal === 'left' || a.horizontal === 'center' || a.horizontal === 'right') s.ha = a.horizontal
    else if (a.horizontal === 'justify' || a.horizontal === 'distributed') s.ha = 'left'
    if (a.vertical === 'top' || a.vertical === 'middle' || a.vertical === 'bottom') s.va = a.vertical
    if (a.wrapText) s.wrap = 1
    if (a.indent) s.ind = a.indent
  }
  const bd = cell.border
  if (bd) {
    s.bt = borderIn(bd.top)
    s.br = borderIn(bd.right)
    s.bb = borderIn(bd.bottom)
    s.bl = borderIn(bd.left)
  }
  if (cell.numFmt && cell.numFmt !== 'General') s.fmt = cell.numFmt
  else if (dateFallback) s.fmt = 'dd.mm.yyyy'
  return s
}

function styleOut(s: Style): Partial<ExcelJS.Style> {
  const o: Partial<ExcelJS.Style> = {}
  if (s.ff || s.fs || s.b || s.i || s.u || s.st || s.color) {
    o.font = { name: s.ff ?? 'Calibri', size: s.fs ?? 11, bold: !!s.b, italic: !!s.i, underline: !!s.u, strike: !!s.st, color: argb(s.color) }
  }
  if (s.bg) o.fill = { type: 'pattern', pattern: 'solid', fgColor: argb(s.bg), bgColor: { argb: 'FFFFFFFF' } }
  if (s.ha || s.va || s.wrap || s.ind) o.alignment = { horizontal: s.ha, vertical: s.va, wrapText: !!s.wrap, indent: s.ind }
  const b = (x: Border | undefined): Partial<ExcelJS.Border> | undefined => (x ? { style: x.s, color: argb(x.c) } : undefined)
  if (s.bt || s.br || s.bb || s.bl) o.border = { top: b(s.bt), right: b(s.br), bottom: b(s.bb), left: b(s.bl) }
  if (s.fmt) o.numFmt = s.fmt
  return o
}

// ───────────── условное форматирование ─────────────

const CF_OPS: Record<string, NonNullable<CfRule['op']>> = {
  greaterThan: 'gt',
  lessThan: 'lt',
  greaterThanOrEqual: 'ge',
  lessThanOrEqual: 'le',
  equal: 'eq',
  notEqual: 'ne',
  between: 'between'
}
const CF_OPS_OUT = Object.fromEntries(Object.entries(CF_OPS).map(([k, v]) => [v, k]))

function cfIn(ws: ExcelJS.Worksheet, meta: SheetMeta): void {
  const list = ((ws as unknown as { conditionalFormattings?: unknown }).conditionalFormattings ?? []) as { ref: string; rules: Record<string, unknown>[] }[]
  let n = 0
  for (const cf of list) {
    const range = parseRange(cf.ref.split(' ')[0])
    if (!range) continue
    for (const rule of cf.rules) {
      const style = rule.style as { font?: { color?: ExcelJS.Color; bold?: boolean; italic?: boolean; strike?: boolean }; fill?: { bgColor?: ExcelJS.Color; fgColor?: ExcelJS.Color } } | undefined
      const st = {
        color: colorOf(style?.font?.color),
        bg: colorOf(style?.fill?.bgColor ?? style?.fill?.fgColor),
        b: style?.font?.bold ? (1 as const) : undefined,
        i: style?.font?.italic ? (1 as const) : undefined,
        st: style?.font?.strike ? (1 as const) : undefined
      }
      const id = `cf${++n}`
      const f = (rule.formulae as string[] | undefined) ?? []
      const type = rule.type as string
      if (type === 'cellIs' && CF_OPS[rule.operator as string]) meta.cf.push({ id, range, type: 'cell', op: CF_OPS[rule.operator as string], v1: String(f[0] ?? ''), v2: f[1], style: st })
      else if (type === 'containsText') meta.cf.push({ id, range, type: 'text', op: 'contains', v1: String(rule.text ?? ''), style: st })
      else if (type === 'expression') meta.cf.push({ id, range, type: 'expr', v1: String(f[0] ?? ''), style: st })
      else if (type === 'duplicateValues') meta.cf.push({ id, range, type: 'dup', style: st })
      else if (type === 'uniqueValues') meta.cf.push({ id, range, type: 'unique', style: st })
      else if (type === 'colorScale') {
        const cols = ((rule.color as ExcelJS.Color[] | undefined) ?? []).map((c) => colorOf(c) ?? '#ffffff')
        if (cols.length >= 2) meta.cf.push({ id, range, type: cols.length === 3 ? 'scale3' : 'scale2', colors: cols })
      } else if (type === 'dataBar') meta.cf.push({ id, range, type: 'bar', colors: [colorOf((rule.color as ExcelJS.Color | undefined) ?? undefined) ?? '#638ec6'] })
    }
  }
}

function cfOut(ws: ExcelJS.Worksheet, meta: SheetMeta): void {
  let priority = 1
  for (const r of meta.cf) {
    const ref = rangeStr(r.range)
    const style = r.style && {
      font: { color: argb(r.style.color), bold: !!r.style.b, italic: !!r.style.i, strike: !!r.style.st },
      fill: r.style.bg ? { type: 'pattern' as const, pattern: 'solid' as const, bgColor: argb(r.style.bg), fgColor: argb(r.style.bg) } : undefined
    }
    let rule: Record<string, unknown> | null = null
    if (r.type === 'cell' && r.op && CF_OPS_OUT[r.op]) rule = { type: 'cellIs', operator: CF_OPS_OUT[r.op], formulae: r.op === 'between' ? [r.v1, r.v2] : [r.v1], style }
    else if (r.type === 'text' && r.op === 'contains') rule = { type: 'containsText', operator: 'containsText', text: r.v1, style }
    else if (r.type === 'expr') rule = { type: 'expression', formulae: [r.v1], style }
    else if (r.type === 'dup') rule = { type: 'duplicateValues', style }
    else if (r.type === 'unique') rule = { type: 'uniqueValues', style }
    else if ((r.type === 'scale2' || r.type === 'scale3') && r.colors) {
      const three = r.type === 'scale3'
      rule = {
        type: 'colorScale',
        cfvo: three ? [{ type: 'min' }, { type: 'percentile', value: 50 }, { type: 'max' }] : [{ type: 'min' }, { type: 'max' }],
        color: r.colors.map((c) => argb(c))
      }
    } else if (r.type === 'bar') rule = { type: 'dataBar', cfvo: [{ type: 'min' }, { type: 'max' }], color: argb(r.colors?.[0] ?? '#638ec6') }
    if (!rule) continue
    rule.priority = priority++
    ws.addConditionalFormatting({ ref, rules: [rule as unknown as ExcelJS.ConditionalFormattingRule] })
  }
}

// ───────────── импорт ─────────────

export interface ImportResult {
  wb: Workbook
  warnings: string[]
}

function cleanFormula(f: string): string {
  return normalizeFormula(f.replace(/_xlfn\.(_xlws\.)?/g, '').replace(/^=/, ''), false)
}

function cellRaw(cell: ExcelJS.Cell): { raw: Raw; date: boolean } | null {
  const v = cell.value as unknown
  if (v === null || v === undefined) return null
  switch (cell.type) {
    case ExcelJS.ValueType.Number:
      return { raw: v as number, date: false }
    case ExcelJS.ValueType.String:
    case ExcelJS.ValueType.SharedString:
      return { raw: v as string, date: false }
    case ExcelJS.ValueType.Boolean:
      return { raw: v as boolean, date: false }
    case ExcelJS.ValueType.Date:
      return { raw: dateToSerialFull(v as Date), date: true }
    case ExcelJS.ValueType.Hyperlink:
      return { raw: String((v as { text?: string }).text ?? (v as { hyperlink?: string }).hyperlink ?? ''), date: false }
    case ExcelJS.ValueType.RichText:
      return { raw: ((v as { richText: { text: string }[] }).richText ?? []).map((x) => x.text).join(''), date: false }
    case ExcelJS.ValueType.Formula: {
      const fv = v as { formula?: string; sharedFormula?: string; result?: unknown }
      const f = cell.formula ?? fv.formula
      if (f) return { raw: `=${cleanFormula(f)}`, date: false }
      const res = fv.result
      return res === undefined || res === null || typeof res === 'object' ? null : { raw: res as Raw, date: false }
    }
    case ExcelJS.ValueType.Error:
      return { raw: String((v as { error?: string }).error ?? '#N/A'), date: false }
    default:
      return null
  }
}

export function decodeTableText(bytes: Uint8Array): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8'
  const text = new TextDecoder(encoding).decode(bytes)
  return text.includes('\uFFFD') ? new TextDecoder('windows-1251').decode(bytes) : text
}

export async function importXls(bytes: Uint8Array, locale: string): Promise<ImportResult> {
  // SheetJS also accepts arbitrary text as CSV. Only pass it BIFF or spreadsheet markup.
  const compound = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, i) => bytes[i] === byte)
  const biff = bytes[0] === 0x09 && [0x00, 0x02, 0x04, 0x08].includes(bytes[1])
  const { read, write, set_cptable } = await import('xlsx')
  const options = { cellNF: true, cellStyles: true, cellHTML: false }
  let book
  if (compound || biff) {
    set_cptable(await import('xlsx/dist/cpexcel'))
    book = read(bytes, { ...options, type: 'array' })
  } else {
    const text = decodeTableText(bytes)
    if (!/^\s*</.test(text) || !/<(?:\w+:)?(?:table|workbook)\b/i.test(text)) {
      throw new Error(t('xl.invalidXls'))
    }
    book = read(text, { ...options, type: 'string' })
  }
  if (!book.SheetNames.length) throw new Error(t('xl.invalidXls'))
  const converted = new Uint8Array(write(book, { type: 'array', bookType: 'xlsx' }))
  return importXlsx(converted, locale)
}

export async function importXlsx(bytes: Uint8Array, locale: string): Promise<ImportResult> {
  const warnings = new Set<string>()
  const x = new ExcelJS.Workbook()
  await x.xlsx.load(bytes as unknown as ArrayBuffer)
  const wb = new Workbook(locale, false)
  for (const ws of x.worksheets) {
    const meta = wb.addSheetRaw(wb.uniqueName(ws.name))
    const rows: RawCellContent[][] = []
    ws.eachRow({ includeEmpty: true }, (row, rn) => {
      const r = rn - 1
      if (row.height) meta.rows.set(r, Math.round((row.height * 96) / 72))
      if (row.hidden) meta.rows.hidden.add(r)
      row.eachCell({ includeEmpty: true }, (cell, cn) => {
        const c = cn - 1
        const got = cellRaw(cell)
        const st = styleIn(cell.style as ExcelJS.Style, !!got?.date && !cell.numFmt)
        if (Object.keys(st).length) meta.styles.set(ck(r, c), wb.styles.intern(st))
        if (!got) return
        let raw = got.raw
        if (typeof raw === 'string' && !raw.startsWith('=') && raw !== '') raw = /^[\s=+\-.'$€£\d]/.test(raw) || /^(true|false)$/i.test(raw) ? `'${raw}` : raw
        else if (typeof raw === 'string' && raw.startsWith('=') && cell.type !== ExcelJS.ValueType.Formula) raw = `'${raw}`
        while (rows.length <= r) rows.push([])
        const line = rows[r]
        while (line.length <= c) line.push(null)
        line[c] = raw as RawCellContent
      })
    })
    if (rows.length) wb.hf.setSheetContent(meta.id, rows)
    const dflt = ws.properties.defaultColWidth
    if (dflt) meta.cols.def = Math.round(dflt * 7 + 5)
    if (ws.properties.defaultRowHeight) meta.rows.def = Math.round((ws.properties.defaultRowHeight * 96) / 72)
    ws.columns?.forEach((col, i) => {
      if (col.width) meta.cols.set(i, Math.round(col.width * 7 + 5))
      if (col.hidden) meta.cols.hidden.add(i)
    })
    meta.cols.touch()
    meta.rows.touch()
    const merges = ((ws.model as unknown as { merges?: string[] }).merges ?? []) as string[]
    for (const m of merges) {
      const r = parseRange(m)
      if (r) meta.merges.push(r)
    }
    const v = ws.views?.[0] as { state?: string; xSplit?: number; ySplit?: number } | undefined
    if (v?.state === 'frozen') {
      meta.freezeC = v.xSplit ?? 0
      meta.freezeR = v.ySplit ?? 0
    }
    const af = ws.autoFilter as unknown as string | { from: { row: number; column: number } | string; to: { row: number; column: number } | string } | undefined
    if (af) {
      if (typeof af === 'string') {
        const r = parseRange(af)
        if (r) meta.filter = { rect: r, cols: new Map() }
      } else if (typeof af.from === 'object' && typeof af.to === 'object') {
        meta.filter = { rect: { r1: af.from.row - 1, c1: af.from.column - 1, r2: af.to.row - 1, c2: af.to.column - 1 }, cols: new Map() }
      }
    }
    const tab = (ws.properties.tabColor as ExcelJS.Color | undefined) ?? undefined
    if (tab) meta.tabColor = colorOf(tab)
    cfIn(ws, meta)
    if (ws.getImages().length) warnings.add('images')
    if (ws.model && (ws.model as unknown as { dataValidations?: { model?: object } }).dataValidations?.model && Object.keys((ws.model as unknown as { dataValidations: { model: object } }).dataValidations.model).length) warnings.add('validation')
  }
  if (!wb.sheets.length) wb.addSheetRaw(`${wb.sheetWord}1`)
  try {
    let n = 0
    const byName = new Map(wb.sheets.map((s) => [s.name, s]))
    const skipped = await readCharts(bytes, byName, () => `ch${Date.now().toString(36)}${n++}`)
    if (skipped) warnings.add('charts')
  } catch {
    warnings.add('charts')
  }
  return { wb, warnings: [...warnings] }
}

// ───────────── экспорт ─────────────

export async function exportXlsx(wb: Workbook, extra?: (zipBytes: Uint8Array) => Promise<Uint8Array>): Promise<Uint8Array> {
  const x = new ExcelJS.Workbook()
  x.creator = 'Workspace'
  for (const meta of wb.sheets) {
    const ws = x.addWorksheet(meta.name, {
      properties: { tabColor: argb(meta.tabColor), defaultColWidth: (meta.cols.def - 5) / 7, defaultRowHeight: (meta.rows.def * 72) / 96 },
      views: meta.freezeR || meta.freezeC ? [{ state: 'frozen', xSplit: meta.freezeC, ySplit: meta.freezeR }] : [{}]
    })
    const content = wb.hf.getSheetSerialized(meta.id) as Raw[][]
    const keys = new Set<number>(meta.styles.keys())
    content.forEach((row, r) => row.forEach((v, c) => v !== null && v !== undefined && keys.add(ck(r, c))))
    const sorted = [...keys].sort((a, b) => a - b)
    for (const k of sorted) {
      const [r, c] = unkey(k)
      const cell = ws.getCell(r + 1, c + 1)
      const raw = content[r]?.[c]
      if (raw !== null && raw !== undefined) {
        if (typeof raw === 'string' && raw.startsWith('=')) {
          const v = wb.value(meta, r, c)
          const result = v instanceof DetailedCellError ? { error: v.value as ExcelJS.ErrorValue } : (v as number | string | boolean | null)
          cell.value = { formula: raw.slice(1), result } as ExcelJS.CellFormulaValue
        } else if (typeof raw === 'string' && raw.startsWith("'")) cell.value = raw.slice(1)
        else cell.value = raw
      }
      const sid = meta.styles.get(k)
      if (sid) Object.assign(cell, { style: styleOut(wb.styles.get(sid)) })
    }
    for (const [i, w] of meta.cols.overrides) ws.getColumn(i + 1).width = Math.max(1, (w - 5) / 7)
    for (const i of meta.cols.hidden) ws.getColumn(i + 1).hidden = true
    for (const [i, h] of meta.rows.overrides) ws.getRow(i + 1).height = (h * 72) / 96
    for (const i of meta.rows.hidden) ws.getRow(i + 1).hidden = true
    for (const m of meta.merges) ws.mergeCells(m.r1 + 1, m.c1 + 1, m.r2 + 1, m.c2 + 1)
    if (meta.filter) ws.autoFilter = rangeStr(meta.filter.rect)
    cfOut(ws, meta)
  }
  const buf = (await x.xlsx.writeBuffer()) as ArrayBuffer
  const out = await addCharts(new Uint8Array(buf), wb)
  return extra ? extra(out) : out
}

// ───────────── CSV ─────────────

export function importCsv(text: string, locale: string): Workbook {
  const wb = new Workbook(locale)
  const meta = wb.sheets[0]
  const body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const head = body.split('\n', 5).join('\n')
  const counts = [';', ',', '\t'].map((d) => ({ d, n: head.split(d).length - 1 }))
  const delim = counts.sort((a, b) => b.n - a.n)[0].n > 0 ? counts[0].d : ','
  const rows = parseDelimited(body.replace(/\n$/, ''), delim)
  const content: RawCellContent[][] = []
  rows.forEach((row, r) => {
    content.push(
      row.map((cell, c) => {
        const p = parseInput(cell, locale)
        if (p.fmt) meta.styles.set(ck(r, c), wb.styles.intern({ fmt: p.fmt }))
        if (cell === '') return null
        if (typeof p.value === 'string') return /^[\s=+\-.'$€£\d]/.test(p.value) || /^(true|false)$/i.test(p.value) ? `'${p.value}` : p.value
        return p.value
      })
    )
  })
  if (content.length) wb.hf.setSheetContent(meta.id, content)
  return wb
}

export function exportCsv(wb: Workbook, meta: SheetMeta): string {
  const used = wb.usedRange(meta)
  const delim = wb.locale.startsWith('ru') ? ';' : ','
  const lines: string[] = []
  for (let r = 0; r < used.rows; r++) {
    const cells: string[] = []
    for (let c = 0; c < used.cols; c++) {
      const d = wb.display(meta, r, c)
      const t = d.t.replace(/\u00a0/g, ' ')
      cells.push(new RegExp(`[${delim}"\\n]`).test(t) ? `"${t.replace(/"/g, '""')}"` : t)
    }
    lines.push(cells.join(delim))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

export { colName, MAX_COLS, MAX_ROWS, DEFAULT_COL_W, DEFAULT_ROW_H }
export type { Rect }
