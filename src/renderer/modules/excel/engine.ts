import { HyperFormula, DetailedCellError, type RawCellContent } from 'hyperformula'
import { ruRU } from 'hyperformula/i18n/languages'
import {
  Axis,
  MAX_COLS,
  MAX_ROWS,
  StyleTable,
  addr,
  ck,
  dateToSerialFull,
  formatNumber,
  normalizeFormula,
  normRect,
  parseInput,
  rectsIntersect,
  setFunctionAliases,
  shiftFormula,
  unkey,
  type Rect,
  type Style
} from './model'

export type Raw = string | number | boolean | null

export interface CfStyle {
  color?: string
  bg?: string
  b?: 1
  i?: 1
  st?: 1
}

export interface CfRule {
  id: string
  range: Rect
  type: 'cell' | 'text' | 'dup' | 'unique' | 'top' | 'bottom' | 'scale2' | 'scale3' | 'bar' | 'expr'
  op?: 'gt' | 'lt' | 'ge' | 'le' | 'eq' | 'ne' | 'between' | 'contains' | 'ncontains' | 'begins' | 'ends' | 'blank' | 'nblank' | 'error'
  v1?: string
  v2?: string
  style?: CfStyle
  colors?: string[]
}

export interface ChartDef {
  id: string
  type: 'col' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter'
  title: string
  /** диапазон данных на листе-владельце */
  range: Rect
  x: number
  y: number
  w: number
  h: number
  stacked?: boolean
  legend: boolean
  /** имя листа с данными, если он отличается от листа, на котором лежит диаграмма */
  src?: string
}

export interface FilterState {
  rect: Rect
  /** столбец → разрешённые значения (отображаемый текст) */
  cols: Map<number, Set<string>>
}

export interface SheetMeta {
  id: number
  name: string
  styles: Map<number, number>
  colStyle: Map<number, number>
  rowStyle: Map<number, number>
  cols: Axis
  rows: Axis
  merges: Rect[]
  freezeR: number
  freezeC: number
  filter: FilterState | null
  cf: CfRule[]
  charts: ChartDef[]
  tabColor?: string
}

export const DEFAULT_COL_W = 72
export const DEFAULT_ROW_H = 20

export interface Disp {
  t: string
  kind: '' | 'n' | 's' | 'b' | 'e'
  v: number | string | boolean | null
}

interface Step {
  label: string
  undo(): void
  redo(): void
}

interface CellSnap {
  raw: Raw
  sid: number
}

interface MetaLite {
  name: string
  cols: [number, number][]
  colsHidden: number[]
  rows: [number, number][]
  rowsHidden: number[]
  colDef: number
  rowDef: number
  merges: Rect[]
  freezeR: number
  freezeC: number
  filter: { rect: Rect; cols: [number, string[]][] } | null
  cf: CfRule[]
  charts: ChartDef[]
  rowStyle: [number, number][]
  colStyle: [number, number][]
  tabColor?: string
}

interface SheetFull {
  ref: SheetMeta
  content: Raw[][]
  meta: MetaLite
  styles: [number, number][]
}

const clone = <T>(v: T): T => structuredClone(v)

function enToRu(): Map<string, string> {
  const m = new Map<string, string>()
  const fns = (ruRU as unknown as { functions: Record<string, string> }).functions
  for (const [en, ru] of Object.entries(fns)) m.set(ru.toUpperCase(), en)
  return m
}

let aliasesReady = false

export class Workbook {
  hf!: HyperFormula
  styles = new StyleTable()
  sheets: SheetMeta[] = []
  locale = 'ru-RU'
  version = 0
  private listeners = new Set<() => void>()
  private history: Step[] = []
  private redoStack: Step[] = []
  private cur: {
    label: string
    meta: SheetMeta
    metaBefore: MetaLite
    before: Map<number, CellSnap>
  } | null = null

  constructor(locale = 'ru-RU', init = true) {
    this.locale = locale
    if (!aliasesReady) {
      setFunctionAliases(enToRu())
      aliasesReady = true
    }
    this.hf = this.newEngine()
    if (init) this.addSheetRaw(`${this.sheetWord}1`)
  }

  get sheetWord(): string {
    return this.locale.startsWith('ru') ? 'Лист' : 'Sheet'
  }

  private newEngine(sheets?: Record<string, RawCellContent[][]>): HyperFormula {
    const cfg = {
      licenseKey: 'gpl-v3',
      maxRows: MAX_ROWS,
      maxColumns: MAX_COLS,
      dateFormats: [] as string[],
      timeFormats: [] as string[],
      parseDateTime: () => undefined,
      functionArgSeparator: ',',
      useColumnIndex: false,
      localeLang: 'en'
    }
    return sheets ? HyperFormula.buildFromSheets(sheets, cfg) : HyperFormula.buildEmpty(cfg)
  }

  // ───────────── события ─────────────

  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private emit(): void {
    this.version++
    for (const cb of this.listeners) cb()
  }

  get canUndo(): boolean {
    return this.history.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }

  // ───────────── листы ─────────────

  private makeMeta(id: number, name: string): SheetMeta {
    return {
      id,
      name,
      styles: new Map(),
      colStyle: new Map(),
      rowStyle: new Map(),
      cols: new Axis(DEFAULT_COL_W, MAX_COLS),
      rows: new Axis(DEFAULT_ROW_H, MAX_ROWS),
      merges: [],
      freezeR: 0,
      freezeC: 0,
      filter: null,
      cf: [],
      charts: []
    }
  }

  addSheetRaw(name: string): SheetMeta {
    const real = this.hf.addSheet(name)
    const m = this.makeMeta(this.hf.getSheetId(real)!, real)
    this.sheets.push(m)
    return m
  }

  uniqueName(base: string): string {
    const names = new Set(this.sheets.map((s) => s.name.toLowerCase()))
    const clean = base.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || this.sheetWord
    if (!names.has(clean.toLowerCase())) return clean
    for (let i = 2; ; i++) {
      const n = `${clean.slice(0, 28)} (${i})`
      if (!names.has(n.toLowerCase())) return n
    }
  }

  byName(name: string): SheetMeta | undefined {
    return this.sheets.find((s) => s.name.toLowerCase() === name.toLowerCase())
  }

  addSheet(name?: string): SheetMeta {
    const before = this.snapAll()
    const m = this.addSheetRaw(this.uniqueName(name ?? `${this.sheetWord}${this.sheets.length + 1}`))
    this.pushSnapStep('add-sheet', before)
    this.emit()
    return m
  }

  removeSheet(m: SheetMeta): void {
    if (this.sheets.length <= 1) return
    const before = this.snapAll()
    this.hf.removeSheet(m.id)
    this.sheets.splice(this.sheets.indexOf(m), 1)
    this.pushSnapStep('remove-sheet', before)
    this.emit()
  }

  renameSheet(m: SheetMeta, name: string): boolean {
    const n = name.replace(/[\\/?*[\]:]/g, '').slice(0, 31).trim()
    if (!n || (this.byName(n) && this.byName(n) !== m)) return false
    const before = this.snapAll()
    const old = m.name
    this.hf.renameSheet(m.id, n)
    m.name = n
    for (const s of this.sheets) for (const ch of s.charts) if (ch.src === old) ch.src = n
    this.pushSnapStep('rename-sheet', before)
    this.emit()
    return true
  }

  moveSheet(m: SheetMeta, to: number): void {
    const from = this.sheets.indexOf(m)
    if (from < 0 || from === to) return
    const move = (a: number, b: number): void => {
      const [x] = this.sheets.splice(a, 1)
      this.sheets.splice(b, 0, x)
      this.emit()
    }
    move(from, to)
    this.push({ label: 'move-sheet', undo: () => move(to, from), redo: () => move(from, to) })
  }

  duplicateSheet(m: SheetMeta): SheetMeta {
    const before = this.snapAll()
    const name = this.uniqueName(`${m.name} (${this.locale.startsWith('ru') ? 'копия' : 'copy'})`)
    const content = this.hf.getSheetSerialized(m.id) as Raw[][]
    const real = this.hf.addSheet(name)
    const id = this.hf.getSheetId(real)!
    this.hf.setSheetContent(id, content as RawCellContent[][])
    const meta = this.metaFromLite(this.makeMeta(id, real), this.liteOf(m))
    meta.name = real
    meta.styles = new Map(m.styles)
    this.sheets.splice(this.sheets.indexOf(m) + 1, 0, meta)
    this.pushSnapStep('dup-sheet', before)
    this.emit()
    return meta
  }

  // ───────────── чтение ─────────────

  private addrOf(m: SheetMeta, r: number, c: number): { sheet: number; row: number; col: number } {
    return { sheet: m.id, row: r, col: c }
  }

  raw(m: SheetMeta, r: number, c: number): Raw {
    const v = this.ser(m, r, c)
    if (typeof v === 'string' && v.startsWith("'")) return v.slice(1)
    return v
  }

  isFormula(m: SheetMeta, r: number, c: number): boolean {
    return this.hf.doesCellHaveFormula(this.addrOf(m, r, c))
  }

  /** Что показывать в поле редактирования */
  editText(m: SheetMeta, r: number, c: number): string {
    const raw = this.raw(m, r, c)
    if (raw === null) return ''
    if (this.isFormula(m, r, c)) return String(raw)
    const s = this.styleAt(m, r, c)
    const dec = (n: number | string): string => String(n).replace('.', this.locale.startsWith('ru') ? ',' : '.')
    if (typeof raw === 'number') {
      if (s.fmt && /^[0#.,]*%$/.test(s.fmt)) return `${dec(+(raw * 100).toPrecision(12))}%`
      return dec(raw)
    }
    if (typeof raw === 'boolean') return raw ? 'TRUE' : 'FALSE'
    // текст, который иначе разобрался бы как число, дата или формула, показываем с апострофом
    if (typeof raw === 'string' && s.fmt !== '@' && (/^[=']/.test(raw) || typeof parseInput(raw, this.locale).value !== 'string')) return `'${raw}`
    return raw
  }

  value(m: SheetMeta, r: number, c: number): number | string | boolean | null | DetailedCellError {
    const a = this.addrOf(m, r, c)
    if (!this.hf.isEvaluationSuspended()) return this.hf.getCellValue(a) as never
    // внутри транзакции расчёт приостановлен: досчитываем накопленное и снова приостанавливаем
    this.hf.resumeEvaluation()
    try {
      return this.hf.getCellValue(a) as never
    } finally {
      this.hf.suspendEvaluation()
    }
  }

  /** Сериализованное содержимое ячейки; работает и при приостановленном расчёте */
  private ser(m: SheetMeta, r: number, c: number): Raw {
    const s = (this.hf as unknown as { _serialization: { getCellSerialized(a: object): unknown } })._serialization
    const v = s.getCellSerialized(this.addrOf(m, r, c)) as Raw | undefined
    return v === undefined ? null : v
  }

  display(m: SheetMeta, r: number, c: number): Disp {
    const v = this.value(m, r, c)
    if (v === null || v === undefined) return { t: '', kind: '', v: null }
    if (v instanceof DetailedCellError) return { t: v.value, kind: 'e', v: v.value }
    if (typeof v === 'number') {
      const s = this.styleAt(m, r, c)
      return { t: formatNumber(v, s.fmt, this.locale), kind: 'n', v }
    }
    if (typeof v === 'boolean') return { t: this.locale.startsWith('ru') ? (v ? 'ИСТИНА' : 'ЛОЖЬ') : v ? 'TRUE' : 'FALSE', kind: 'b', v }
    return { t: v, kind: 's', v }
  }

  styleId(m: SheetMeta, r: number, c: number): number {
    return m.styles.get(ck(r, c)) ?? m.rowStyle.get(r) ?? m.colStyle.get(c) ?? 0
  }

  styleAt(m: SheetMeta, r: number, c: number): Style {
    return this.styles.get(this.styleId(m, r, c))
  }

  usedRange(m: SheetMeta): { rows: number; cols: number } {
    const d = this.hf.getSheetDimensions(m.id)
    let rows = d.height
    let cols = d.width
    for (const k of m.styles.keys()) {
      const [r, c] = unkey(k)
      if (r + 1 > rows) rows = r + 1
      if (c + 1 > cols) cols = c + 1
    }
    return { rows, cols }
  }

  mergeAt(m: SheetMeta, r: number, c: number): Rect | null {
    for (const x of m.merges) if (r >= x.r1 && r <= x.r2 && c >= x.c1 && c <= x.c2) return x
    return null
  }

  // ───────────── история ─────────────

  private push(step: Step): void {
    this.history.push(step)
    if (this.history.length > 60) this.history.shift()
    this.redoStack = []
  }

  undo(): void {
    const s = this.history.pop()
    if (!s) return
    s.undo()
    this.redoStack.push(s)
    this.emit()
  }

  redo(): void {
    const s = this.redoStack.pop()
    if (!s) return
    s.redo()
    this.history.push(s)
    this.emit()
  }

  // ───────────── снимки ─────────────

  private liteOf(m: SheetMeta): MetaLite {
    return {
      name: m.name,
      cols: [...m.cols.overrides],
      colsHidden: [...m.cols.hidden],
      rows: [...m.rows.overrides],
      rowsHidden: [...m.rows.hidden],
      colDef: m.cols.def,
      rowDef: m.rows.def,
      merges: clone(m.merges),
      freezeR: m.freezeR,
      freezeC: m.freezeC,
      filter: m.filter ? { rect: { ...m.filter.rect }, cols: [...m.filter.cols].map(([c, s]) => [c, [...s]] as [number, string[]]) } : null,
      cf: clone(m.cf),
      charts: clone(m.charts),
      rowStyle: [...m.rowStyle],
      colStyle: [...m.colStyle],
      tabColor: m.tabColor
    }
  }

  private metaFromLite(m: SheetMeta, l: MetaLite): SheetMeta {
    m.name = l.name
    m.cols.reset()
    m.rows.reset()
    m.cols.def = l.colDef
    m.rows.def = l.rowDef
    for (const [i, s] of l.cols) m.cols.set(i, s)
    for (const [i, s] of l.rows) m.rows.set(i, s)
    m.cols.hidden = new Set(l.colsHidden)
    m.rows.hidden = new Set(l.rowsHidden)
    m.cols.touch()
    m.rows.touch()
    m.merges = clone(l.merges)
    m.freezeR = l.freezeR
    m.freezeC = l.freezeC
    m.filter = l.filter ? { rect: { ...l.filter.rect }, cols: new Map(l.filter.cols.map(([c, s]) => [c, new Set(s)])) } : null
    m.cf = clone(l.cf)
    m.charts = clone(l.charts)
    m.rowStyle = new Map(l.rowStyle)
    m.colStyle = new Map(l.colStyle)
    m.tabColor = l.tabColor
    return m
  }

  private snapAll(): { order: SheetFull[] } {
    return {
      order: this.sheets.map((m) => ({
        ref: m,
        content: this.hf.getSheetSerialized(m.id) as Raw[][],
        meta: this.liteOf(m),
        styles: [...m.styles]
      }))
    }
  }

  private restoreAll(snap: { order: SheetFull[] }): void {
    const sheets: Record<string, RawCellContent[][]> = {}
    for (const s of snap.order) sheets[s.meta.name] = s.content as RawCellContent[][]
    this.hf = this.newEngine(sheets)
    this.sheets = snap.order.map((s) => {
      const m = s.ref
      m.id = this.hf.getSheetId(s.meta.name)!
      this.metaFromLite(m, s.meta)
      m.styles = new Map(s.styles)
      return m
    })
  }

  private pushSnapStep(label: string, before: ReturnType<Workbook['snapAll']>): void {
    const after = this.snapAll()
    this.push({
      label,
      undo: () => this.restoreAll(before),
      redo: () => this.restoreAll(after)
    })
  }

  /** Операция, которая переписывает всё содержимое (вставка строк, сортировка…) */
  structural(label: string, fn: () => void): void {
    const before = this.snapAll()
    fn()
    this.pushSnapStep(label, before)
    this.emit()
  }

  // ───────────── транзакции по ячейкам ─────────────

  private snapCell(m: SheetMeta, r: number, c: number): CellSnap {
    return { raw: this.ser(m, r, c), sid: m.styles.get(ck(r, c)) ?? 0 }
  }

  private touch(m: SheetMeta, r: number, c: number): void {
    if (!this.cur || this.cur.meta !== m) return
    const k = ck(r, c)
    if (!this.cur.before.has(k)) this.cur.before.set(k, this.snapCell(m, r, c))
  }

  /** Группирует изменения одного листа в один шаг истории */
  tx(label: string, m: SheetMeta, fn: () => void): void {
    if (this.cur) {
      fn()
      return
    }
    this.cur = { label, meta: m, metaBefore: this.liteOf(m), before: new Map() }
    this.hf.suspendEvaluation()
    try {
      fn()
    } finally {
      this.hf.resumeEvaluation()
      const c = this.cur
      this.cur = null
      if (c) this.commit(c)
    }
    this.emit()
  }

  private commit(c: NonNullable<Workbook['cur']>): void {
    const m = c.meta
    const after = new Map<number, CellSnap>()
    for (const k of c.before.keys()) {
      const [r, col] = unkey(k)
      after.set(k, this.snapCell(m, r, col))
    }
    const metaAfter = this.liteOf(m)
    const metaChanged = JSON.stringify(metaAfter) !== JSON.stringify(c.metaBefore)
    let cellsChanged = false
    for (const [k, b] of c.before) {
      const a = after.get(k)!
      if (a.raw !== b.raw || a.sid !== b.sid) {
        cellsChanged = true
        break
      }
    }
    if (!metaChanged && !cellsChanged) return
    const apply = (cells: Map<number, CellSnap>, meta: MetaLite): void => {
      this.hf.suspendEvaluation()
      for (const [k, s] of cells) {
        const [r, col] = unkey(k)
        this.hf.setCellContents(this.addrOf(m, r, col), s.raw as RawCellContent)
        if (s.sid) m.styles.set(k, s.sid)
        else m.styles.delete(k)
      }
      this.hf.resumeEvaluation()
      this.metaFromLite(m, meta)
    }
    const before = c.before
    const metaBefore = c.metaBefore
    this.push({ label: c.label, undo: () => apply(before, metaBefore), redo: () => apply(after, metaAfter) })
  }

  // ───────────── запись ─────────────

  private toHf(v: string | number | boolean | null): RawCellContent {
    if (typeof v === 'string' && v !== '' && (/^[\s=+\-.'$€£\d]/.test(v) || /^(true|false)$/i.test(v))) return `'${v}`
    return v as RawCellContent
  }

  setRaw(m: SheetMeta, r: number, c: number, v: Raw, isFormula = false): void {
    this.touch(m, r, c)
    const val: Raw = v === '' ? null : v
    this.hf.setCellContents(this.addrOf(m, r, c), isFormula ? (val as string) : this.toHf(val))
  }

  setStyleId(m: SheetMeta, r: number, c: number, sid: number): void {
    this.touch(m, r, c)
    if (sid) m.styles.set(ck(r, c), sid)
    else m.styles.delete(ck(r, c))
  }

  /** Ввод пользователя: разбирает текст как Excel (формула / число / дата / %…) */
  setInput(m: SheetMeta, r: number, c: number, text: string): void {
    this.tx('Ввод', m, () => {
      if (text.startsWith('=') && text.length > 1) {
        this.setRaw(m, r, c, normalizeFormula(text), true)
        return
      }
      const sty = this.styleAt(m, r, c)
      if (sty.fmt === '@') {
        this.setRaw(m, r, c, text)
        return
      }
      const p = parseInput(text, this.locale)
      this.setRaw(m, r, c, p.value as Raw)
      if (p.fmt && !sty.fmt) this.setStyleId(m, r, c, this.styles.patch(this.styleId(m, r, c), { fmt: p.fmt }))
    })
  }

  clear(m: SheetMeta, rects: Rect[], what: 'contents' | 'formats' | 'all' = 'contents'): void {
    this.tx('Очистка', m, () => {
      const used = this.usedRange(m)
      for (const rect of rects) {
        const r2 = Math.min(rect.r2, used.rows)
        const c2 = Math.min(rect.c2, used.cols)
        for (let r = rect.r1; r <= r2; r++) {
          for (let c = rect.c1; c <= c2; c++) {
            if (what !== 'formats') this.setRaw(m, r, c, null)
            if (what !== 'contents') this.setStyleId(m, r, c, 0)
          }
        }
        if (what !== 'contents') {
          if (rect.r1 === 0 && rect.r2 === MAX_ROWS - 1) for (let c = rect.c1; c <= rect.c2; c++) m.colStyle.delete(c)
          if (rect.c1 === 0 && rect.c2 === MAX_COLS - 1) for (let r = rect.r1; r <= rect.r2; r++) m.rowStyle.delete(r)
        }
      }
    })
  }

  /** Применяет часть стиля ко всем ячейкам диапазонов (целые строки/столбцы — через rowStyle/colStyle) */
  applyStyle(m: SheetMeta, rects: Rect[], patch: Partial<Record<keyof Style, unknown>> | ((s: Style, r: number, c: number) => Partial<Record<keyof Style, unknown>>)): void {
    this.tx('Формат', m, () => {
      const used = this.usedRange(m)
      for (const rect of rects) {
        const fullCols = rect.r1 === 0 && rect.r2 === MAX_ROWS - 1
        const fullRows = rect.c1 === 0 && rect.c2 === MAX_COLS - 1
        const rEnd = fullCols ? Math.min(rect.r2, used.rows + 50) : rect.r2
        const cEnd = fullRows ? Math.min(rect.c2, used.cols + 20) : rect.c2
        if (rectCellsBig(rect) && !fullCols && !fullRows) return
        const pat = (r: number, c: number): Partial<Record<keyof Style, unknown>> => (typeof patch === 'function' ? patch(this.styleAt(m, r, c), r, c) : patch)
        if (fullCols) for (let c = rect.c1; c <= rect.c2; c++) m.colStyle.set(c, this.styles.patch(m.colStyle.get(c) ?? 0, pat(0, c)))
        if (fullRows) for (let r = rect.r1; r <= rect.r2; r++) m.rowStyle.set(r, this.styles.patch(m.rowStyle.get(r) ?? 0, pat(r, 0)))
        for (let r = rect.r1; r <= rEnd; r++) {
          for (let c = rect.c1; c <= cEnd; c++) {
            if (fullCols && fullRows) continue
            const base = this.styleId(m, r, c)
            this.setStyleId(m, r, c, this.styles.patch(base, pat(r, c)))
          }
        }
      }
    })
  }

  // ───────────── объединение ─────────────

  merge(m: SheetMeta, rect: Rect): void {
    const rc = normRect(rect)
    if (rc.r1 === rc.r2 && rc.c1 === rc.c2) return
    this.tx('Объединение', m, () => {
      m.merges = m.merges.filter((x) => !rectsIntersect(x, rc))
      for (let r = rc.r1; r <= rc.r2; r++) {
        for (let c = rc.c1; c <= rc.c2; c++) {
          if (r === rc.r1 && c === rc.c1) continue
          this.setRaw(m, r, c, null)
        }
      }
      m.merges.push(rc)
    })
  }

  unmerge(m: SheetMeta, rect: Rect): void {
    this.tx('Разделение', m, () => {
      m.merges = m.merges.filter((x) => !rectsIntersect(x, rect))
    })
  }

  // ───────────── размеры ─────────────

  setColWidth(m: SheetMeta, cols: number[], w: number): void {
    this.tx('Ширина', m, () => {
      for (const c of cols) m.cols.set(c, Math.max(8, Math.round(w)))
    })
  }

  setRowHeight(m: SheetMeta, rows: number[], h: number): void {
    this.tx('Высота', m, () => {
      for (const r of rows) m.rows.set(r, Math.max(8, Math.round(h)))
    })
  }

  setHidden(m: SheetMeta, axis: 'row' | 'col', idx: number[], hide: boolean): void {
    this.tx(hide ? 'Скрытие' : 'Показ', m, () => {
      const a = axis === 'row' ? m.rows : m.cols
      for (const i of idx) {
        if (hide) a.hidden.add(i)
        else a.hidden.delete(i)
      }
      a.touch()
    })
  }

  setFreeze(m: SheetMeta, rows: number, cols: number): void {
    this.tx('Закрепление', m, () => {
      m.freezeR = rows
      m.freezeC = cols
    })
  }

  // ───────────── вставка / удаление строк и столбцов ─────────────

  private shiftAxisData(m: SheetMeta, axis: 'row' | 'col', at: number, delta: number): void {
    const isRow = axis === 'row'
    const cnt = Math.abs(delta)
    const mapIdx = (i: number): number | null => {
      if (delta > 0) return i >= at ? i + delta : i
      if (i >= at && i < at + cnt) return null
      return i >= at + cnt ? i - cnt : i
    }
    const styles = new Map<number, number>()
    for (const [k, v] of m.styles) {
      const [r, c] = unkey(k)
      const n = mapIdx(isRow ? r : c)
      if (n === null) continue
      styles.set(isRow ? ck(n, c) : ck(r, n), v)
    }
    m.styles = styles
    const remap = (mp: Map<number, number>): Map<number, number> => {
      const o = new Map<number, number>()
      for (const [i, v] of mp) {
        const n = mapIdx(i)
        if (n !== null) o.set(n, v)
      }
      return o
    }
    if (isRow) m.rowStyle = remap(m.rowStyle)
    else m.colStyle = remap(m.colStyle)
    const ax = isRow ? m.rows : m.cols
    const ov = [...ax.overrides]
    const hid = [...ax.hidden]
    ax.reset()
    for (const [i, s] of ov) {
      const n = mapIdx(i)
      if (n !== null) ax.set(n, s)
    }
    for (const i of hid) {
      const n = mapIdx(i)
      if (n !== null) ax.hidden.add(n)
    }
    ax.touch()
    const fixRect = (r: Rect): Rect | null => {
      const lo = isRow ? r.r1 : r.c1
      const hi = isRow ? r.r2 : r.c2
      let nl = lo
      let nh = hi
      if (delta > 0) {
        if (lo >= at) nl += delta
        if (hi >= at) nh += delta
      } else {
        const end = at + cnt - 1
        if (lo >= at && hi <= end) return null
        if (lo > end) nl -= cnt
        else if (lo >= at) nl = at
        if (hi > end) nh -= cnt
        else if (hi >= at) nh = at - 1
      }
      return isRow ? { ...r, r1: nl, r2: nh } : { ...r, c1: nl, c2: nh }
    }
    m.merges = m.merges.map(fixRect).filter((x): x is Rect => !!x && !(x.r1 === x.r2 && x.c1 === x.c2))
    m.cf = m.cf.map((x) => ({ ...x, range: fixRect(x.range) as Rect })).filter((x) => x.range)
    m.charts = m.charts.map((x) => (x.src ? x : { ...x, range: (fixRect(x.range) ?? x.range) as Rect }))
    if (m.filter) {
      const f = fixRect(m.filter.rect)
      m.filter = f ? { rect: f, cols: m.filter.cols } : null
    }
    if (isRow && at < m.freezeR) m.freezeR = Math.max(0, delta > 0 ? m.freezeR + delta : m.freezeR - Math.min(cnt, m.freezeR - at))
    if (!isRow && at < m.freezeC) m.freezeC = Math.max(0, delta > 0 ? m.freezeC + delta : m.freezeC - Math.min(cnt, m.freezeC - at))
  }

  insert(m: SheetMeta, axis: 'row' | 'col', at: number, count: number): void {
    this.structural('Вставка', () => {
      if (axis === 'row') this.hf.addRows(m.id, [at, count])
      else this.hf.addColumns(m.id, [at, count])
      this.shiftAxisData(m, axis, at, count)
    })
  }

  remove(m: SheetMeta, axis: 'row' | 'col', at: number, count: number): void {
    this.structural('Удаление', () => {
      if (axis === 'row') this.hf.removeRows(m.id, [at, count])
      else this.hf.removeColumns(m.id, [at, count])
      this.shiftAxisData(m, axis, at, -count)
    })
  }

  // ───────────── сортировка ─────────────

  sort(m: SheetMeta, rect: Rect, col: number, asc: boolean, header: boolean): void {
    const r1 = rect.r1 + (header ? 1 : 0)
    if (r1 >= rect.r2) return
    this.tx('Сортировка', m, () => {
      const rows: { orig: number; key: ReturnType<Workbook['value']>; cells: { raw: Raw; sid: number; f: boolean }[] }[] = []
      for (let r = r1; r <= rect.r2; r++) {
        const cells = []
        for (let c = rect.c1; c <= rect.c2; c++) cells.push({ raw: this.ser(m, r, c), sid: m.styles.get(ck(r, c)) ?? 0, f: this.isFormula(m, r, c) })
        rows.push({ orig: r, key: this.value(m, r, col), cells })
      }
      const rank = (v: unknown): number => (v === null || v === undefined || v === '' ? 4 : v instanceof DetailedCellError ? 3 : typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2)
      const cmp = (a: unknown, b: unknown): number => {
        const ra = rank(a)
        const rb = rank(b)
        if (ra !== rb) return ra - rb
        if (ra === 0 || ra === 2) return Number(a) - Number(b)
        if (ra === 1) return (a as string).localeCompare(b as string, undefined, { numeric: true, sensitivity: 'base' })
        return 0
      }
      rows.sort((x, y) => {
        const rx = rank(x.key)
        const ry = rank(y.key)
        if (rx === 4 || ry === 4) return rx === ry ? x.orig - y.orig : rx === 4 ? 1 : -1
        const d = cmp(x.key, y.key)
        return (asc ? d : -d) || x.orig - y.orig
      })
      rows.forEach((row, i) => {
        const r = r1 + i
        row.cells.forEach((cell, j) => {
          const c = rect.c1 + j
          this.touch(m, r, c)
          const raw = cell.f && typeof cell.raw === 'string' ? shiftFormula(cell.raw, r - row.orig, 0) : cell.raw
          this.hf.setCellContents(this.addrOf(m, r, c), raw as RawCellContent)
          if (cell.sid) m.styles.set(ck(r, c), cell.sid)
          else m.styles.delete(ck(r, c))
        })
      })
    })
  }

  // ───────────── копирование / вставка / заполнение ─────────────

  copyCells(m: SheetMeta, rect: Rect): ClipData {
    const cells: ClipData['cells'] = []
    const values: Raw[][] = []
    for (let r = rect.r1; r <= rect.r2; r++) {
      const row = []
      const vrow: Raw[] = []
      for (let c = rect.c1; c <= rect.c2; c++) {
        row.push({ raw: this.ser(m, r, c), f: this.isFormula(m, r, c), sid: m.styles.get(ck(r, c)) ?? 0 })
        const v = this.value(m, r, c)
        vrow.push(v instanceof DetailedCellError ? null : (v as Raw))
      }
      cells.push(row)
      values.push(vrow)
    }
    return { rect, cells, values, merges: m.merges.filter((x) => x.r1 >= rect.r1 && x.r2 <= rect.r2 && x.c1 >= rect.c1 && x.c2 <= rect.c2) }
  }

  pasteCells(m: SheetMeta, clip: ClipData, r0: number, c0: number, what: 'all' | 'values' | 'formats' = 'all'): Rect {
    const h = clip.cells.length
    const w = clip.cells[0]?.length ?? 0
    const target: Rect = { r1: r0, c1: c0, r2: Math.min(r0 + h - 1, MAX_ROWS - 1), c2: Math.min(c0 + w - 1, MAX_COLS - 1) }
    this.tx('Вставка', m, () => {
      for (let i = 0; i < h; i++) {
        for (let j = 0; j < w; j++) {
          const r = r0 + i
          const c = c0 + j
          if (r >= MAX_ROWS || c >= MAX_COLS) continue
          const cell = clip.cells[i][j]
          if (what !== 'formats') {
            let raw = cell.raw
            if (cell.f && typeof raw === 'string') raw = what === 'values' ? (this.valueRaw(clip, i, j) ?? null) : shiftFormula(raw, r - (clip.rect.r1 + i), c - (clip.rect.c1 + j))
            this.touch(m, r, c)
            this.hf.setCellContents(this.addrOf(m, r, c), raw as RawCellContent)
          }
          if (what !== 'values') this.setStyleId(m, r, c, cell.sid)
        }
      }
      if (what === 'all') {
        m.merges = m.merges.filter((x) => !rectsIntersect(x, target))
        for (const x of clip.merges) m.merges.push({ r1: x.r1 - clip.rect.r1 + r0, c1: x.c1 - clip.rect.c1 + c0, r2: x.r2 - clip.rect.r1 + r0, c2: x.c2 - clip.rect.c1 + c0 })
      }
    })
    return target
  }

  private valueRaw(clip: ClipData, i: number, j: number): Raw | undefined {
    return clip.values?.[i]?.[j]
  }

  /** Заполнение: dest — только новые ячейки рядом с src. Серии чисел/дат, текст с числом, иначе копия с переносом формул */
  fill(m: SheetMeta, src: Rect, dest: Rect): void {
    const vertical = dest.r1 > src.r2 || dest.r2 < src.r1
    const forward = vertical ? dest.r1 > src.r2 : dest.c1 > src.c2
    const lines = vertical ? src.c2 - src.c1 + 1 : src.r2 - src.r1 + 1
    const len = vertical ? src.r2 - src.r1 + 1 : src.c2 - src.c1 + 1
    const total = vertical ? dest.r2 - dest.r1 + 1 : dest.c2 - dest.c1 + 1
    this.tx('Заполнение', m, () => {
      for (let ln = 0; ln < lines; ln++) {
        const cellAt = (k: number): [number, number] => (vertical ? [src.r1 + k, src.c1 + ln] : [src.r1 + ln, src.c1 + k])
        const nums: number[] = []
        let numeric = true
        for (let k = 0; k < len; k++) {
          const [r, c] = cellAt(k)
          const v = this.value(m, r, c)
          if (typeof v === 'number' && !this.isFormula(m, r, c)) nums.push(v)
          else numeric = false
        }
        const step = numeric && nums.length >= 2 ? (nums[nums.length - 1] - nums[0]) / (nums.length - 1) : null
        const sign = forward ? 1 : -1
        for (let t = 0; t < total; t++) {
          const k = forward ? t % len : len - 1 - (t % len)
          const [sr, sc] = cellAt(k)
          const along = forward ? (vertical ? src.r2 : src.c2) + 1 + t : (vertical ? src.r1 : src.c1) - 1 - t
          const tr = vertical ? along : sr
          const tc = vertical ? sc : along
          if (tr < 0 || tc < 0 || tr >= MAX_ROWS || tc >= MAX_COLS) continue
          const cell = this.snapCell(m, sr, sc)
          let raw = cell.raw
          if (this.isFormula(m, sr, sc) && typeof raw === 'string') raw = shiftFormula(raw, tr - sr, tc - sc)
          else if (step !== null) raw = (forward ? nums[nums.length - 1] : nums[0]) + sign * step * (t + 1)
          else if (typeof raw === 'string') {
            const mm = /^(.*?)(\d+)$/.exec(raw)
            if (mm && !raw.startsWith("'")) raw = mm[1] + String(parseInt(mm[2], 10) + sign * (t + 1)).padStart(mm[2].length, '0')
          } else if (typeof raw === 'number' && len === 1 && this.isDateFmtAt(m, sr, sc)) raw = raw + sign * (t + 1)
          this.touch(m, tr, tc)
          this.hf.setCellContents(this.addrOf(m, tr, tc), raw as RawCellContent)
          this.setStyleId(m, tr, tc, cell.sid)
        }
      }
    })
  }

  private isDateFmtAt(m: SheetMeta, r: number, c: number): boolean {
    const f = this.styleAt(m, r, c).fmt
    return !!f && /[dmy]/i.test(f) && !/^0|#/.test(f)
  }

  // ───────────── вспомогательное ─────────────

  tsv(m: SheetMeta, rect: Rect): string {
    const lines: string[] = []
    for (let r = rect.r1; r <= rect.r2; r++) {
      const cols: string[] = []
      for (let c = rect.c1; c <= rect.c2; c++) {
        const d = this.display(m, r, c)
        const t = d.kind === 'n' ? d.t.replace(/\u00a0/g, ' ') : d.t
        cols.push(/[\t\n"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t)
      }
      lines.push(cols.join('\t'))
    }
    return lines.join('\n')
  }

  /** Вставка из внешнего текста (TSV): разбираем каждую ячейку как при вводе */
  pasteText(m: SheetMeta, text: string, r0: number, c0: number): Rect {
    const rows = parseDelimited(text.replace(/\r\n?/g, '\n').replace(/\n$/, ''), '\t')
    let maxC = 0
    this.tx('Вставка', m, () => {
      rows.forEach((row, i) => {
        maxC = Math.max(maxC, row.length)
        row.forEach((cell, j) => {
          const r = r0 + i
          const c = c0 + j
          if (r >= MAX_ROWS || c >= MAX_COLS) return
          this.setInput(m, r, c, cell)
        })
      })
    })
    return { r1: r0, c1: c0, r2: r0 + Math.max(0, rows.length - 1), c2: c0 + Math.max(0, maxC - 1) }
  }

  today(): number {
    return Math.floor(dateToSerialFull(new Date()))
  }

  label(r: number, c: number): string {
    return addr(r, c)
  }
}

export interface ClipData {
  rect: Rect
  cells: { raw: Raw; f: boolean; sid: number }[][]
  merges: Rect[]
  values?: Raw[][]
}

function rectCellsBig(r: Rect): boolean {
  return (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1) > 3_000_000
}

/** Разбор CSV/TSV с кавычками */
export function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"'
          i++
        } else q = false
      } else cur += ch
    } else if (ch === '"' && cur === '') q = true
    else if (ch === delim) {
      row.push(cur)
      cur = ''
    } else if (ch === '\n') {
      row.push(cur)
      rows.push(row)
      row = []
      cur = ''
    } else cur += ch
  }
  row.push(cur)
  rows.push(row)
  return rows
}

