import { format as nf, isDateFormat } from 'numfmt'

export const MAX_ROWS = 1048576
export const MAX_COLS = 16384

export interface Rect {
  r1: number
  c1: number
  r2: number
  c2: number
}

export function colName(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

export function colIndex(s: string): number {
  let n = 0
  for (const ch of s.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64
  return n - 1
}

export const addr = (r: number, c: number, abs = false): string => (abs ? `$${colName(c)}$${r + 1}` : `${colName(c)}${r + 1}`)

export function parseAddr(s: string): { r: number; c: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(s.trim())
  if (!m) return null
  const c = colIndex(m[1])
  const r = parseInt(m[2], 10) - 1
  return r >= 0 && r < MAX_ROWS && c >= 0 && c < MAX_COLS ? { r, c } : null
}

export function normRect(r: Rect): Rect {
  return { r1: Math.min(r.r1, r.r2), c1: Math.min(r.c1, r.c2), r2: Math.max(r.r1, r.r2), c2: Math.max(r.c1, r.c2) }
}

export function parseRange(s: string): Rect | null {
  const t = s.trim().replace(/^'?[^'!]*'?!/, '')
  const parts = t.split(':')
  if (parts.length === 1) {
    const a = parseAddr(parts[0])
    return a ? { r1: a.r, c1: a.c, r2: a.r, c2: a.c } : null
  }
  if (parts.length !== 2) return null
  const a = parseAddr(parts[0])
  const b = parseAddr(parts[1])
  if (a && b) return normRect({ r1: a.r, c1: a.c, r2: b.r, c2: b.c })
  const ca = /^\$?([A-Za-z]{1,3})$/.exec(parts[0])
  const cb = /^\$?([A-Za-z]{1,3})$/.exec(parts[1])
  if (ca && cb) return normRect({ r1: 0, c1: colIndex(ca[1]), r2: MAX_ROWS - 1, c2: colIndex(cb[1]) })
  const ra = /^\$?(\d+)$/.exec(parts[0])
  const rb = /^\$?(\d+)$/.exec(parts[1])
  if (ra && rb) return normRect({ r1: +ra[1] - 1, c1: 0, r2: +rb[1] - 1, c2: MAX_COLS - 1 })
  return null
}

export function rangeStr(r: Rect): string {
  if (r.r1 === r.r2 && r.c1 === r.c2) return addr(r.r1, r.c1)
  if (r.r1 === 0 && r.r2 === MAX_ROWS - 1) return `${colName(r.c1)}:${colName(r.c2)}`
  if (r.c1 === 0 && r.c2 === MAX_COLS - 1) return `${r.r1 + 1}:${r.r2 + 1}`
  return `${addr(r.r1, r.c1)}:${addr(r.r2, r.c2)}`
}

export const inRect = (r: Rect, row: number, col: number): boolean => row >= r.r1 && row <= r.r2 && col >= r.c1 && col <= r.c2
export const rectEq = (a: Rect, b: Rect): boolean => a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2
export const rectsIntersect = (a: Rect, b: Rect): boolean => a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2
export const rectCells = (r: Rect): number => (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1)

export const ck = (r: number, c: number): number => r * MAX_COLS + c
export const unkey = (k: number): [number, number] => [Math.floor(k / MAX_COLS), k % MAX_COLS]

// ───────────── стили ─────────────

export interface Border {
  s: 'thin' | 'medium' | 'thick' | 'dashed' | 'dotted' | 'double' | 'hair'
  c: string
}

export interface Style {
  ff?: string
  fs?: number
  b?: 1
  i?: 1
  u?: 1
  st?: 1
  color?: string
  bg?: string
  ha?: 'left' | 'center' | 'right'
  va?: 'top' | 'middle' | 'bottom'
  wrap?: 1
  ind?: number
  fmt?: string
  bt?: Border
  br?: Border
  bb?: Border
  bl?: Border
}

export const DEFAULT_FONT = 'Calibri'
export const DEFAULT_FS = 11

/** Таблица уникальных стилей: ячейка хранит только числовой id */
export class StyleTable {
  list: Style[] = [{}]
  private idx = new Map<string, number>([['{}', 0]])

  get(id: number): Style {
    return this.list[id] ?? this.list[0]
  }

  intern(s: Style): number {
    const clean: Record<string, unknown> = {}
    for (const k of Object.keys(s).sort()) {
      const v = (s as Record<string, unknown>)[k]
      if (v !== undefined && v !== null && v !== false && v !== '') clean[k] = v
    }
    const key = JSON.stringify(clean)
    let id = this.idx.get(key)
    if (id === undefined) {
      id = this.list.length
      this.list.push(clean as Style)
      this.idx.set(key, id)
    }
    return id
  }

  patch(id: number, p: Partial<Record<keyof Style, unknown>>): number {
    const base: Record<string, unknown> = { ...this.get(id) }
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined || v === null || v === false) delete base[k]
      else base[k] = v
    }
    return this.intern(base as Style)
  }
}

// ───────────── числа и даты ─────────────

const EPOCH = Date.UTC(1899, 11, 30)

export function dateToSerial(y: number, m: number, d: number): number {
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 86400000)
}

export function serialToDate(n: number): Date {
  return new Date(EPOCH + Math.round(n * 86400000))
}

export function dateToSerialFull(d: Date): number {
  return (d.getTime() - EPOCH) / 86400000
}

const cache = new Map<string, string>()

export function formatNumber(v: number, fmt: string | undefined, locale: string): string {
  const key = `${locale}|${fmt ?? ''}|${v}`
  let s = cache.get(key)
  if (s === undefined) {
    try {
      s = nf(fmt || 'General', v, { locale, nbsp: true })
    } catch {
      s = String(v)
    }
    if (cache.size > 20000) cache.clear()
    cache.set(key, s)
  }
  return s
}

export const isDateFmt = (fmt: string | undefined): boolean => {
  try {
    return !!fmt && isDateFormat(fmt)
  } catch {
    return false
  }
}

export interface Parsed {
  value: string | number | boolean
  fmt?: string
}

const BOOL: Record<string, boolean> = { true: true, false: false, 'истина': true, 'ложь': false }
const NUM_SPACES = /^[+-]?(?:\d+|\d{1,3}(?:[ \u00a0]\d{3})+)(?:[.,]\d+)?(?:[eE][+-]?\d+)?$/
const NUM_COMMAS = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/

/** Разбор введённого текста так, как это делает Excel: число, дата, процент, булево или строка */
export function parseInput(text: string, locale: string): Parsed {
  const t = text.trim()
  if (text.startsWith("'")) return { value: text.slice(1) }
  if (t === '') return { value: '' }
  const bl = BOOL[t.toLowerCase()]
  if (bl !== undefined) return { value: bl }
  if (NUM_SPACES.test(t)) {
    const n = Number(t.replace(/[ \u00a0]/g, '').replace(',', '.'))
    if (Number.isFinite(n)) return { value: n, fmt: /\d[ \u00a0]\d{3}/.test(t) ? '#,##0' : undefined }
  }
  if (!locale.startsWith('ru') && NUM_COMMAS.test(t)) return { value: Number(t.replace(/,/g, '')), fmt: '#,##0' }
  const pct = /^([+-]?\d+(?:[.,]\d+)?)\s*%$/.exec(t)
  if (pct) {
    const d = pct[1].split(/[.,]/)[1]?.length ?? 0
    return { value: Math.round(Number(pct[1].replace(',', '.')) * 1e10) / 1e12, fmt: d ? `0.${'0'.repeat(d)}%` : '0%' }
  }
  let m = /^([+-]?\d[\d \u00a0]*(?:[.,]\d+)?)\s*([₽$€£])$/.exec(t)
  let sym = m?.[2]
  let amount = m?.[1]
  if (!m) {
    m = /^([₽$€£])\s*([+-]?\d[\d \u00a0,]*(?:\.\d+)?)$/.exec(t)
    sym = m?.[1]
    amount = m?.[2]
  }
  if (m && sym && amount) {
    const n = Number(amount.replace(/[ \u00a0]/g, '').replace(',', '.'))
    if (Number.isFinite(n)) return { value: n, fmt: sym === '₽' ? '#,##0.00\\ "₽"' : `"${sym}"#,##0.00` }
  }
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})$/.exec(t)
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]
    const [d, mo] = t.includes('/') && !locale.startsWith('ru') ? [+m[2], +m[1]] : [+m[1], +m[2]]
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return { value: dateToSerial(y, mo, d), fmt: 'dd.mm.yyyy' }
  }
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t)
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) return { value: dateToSerial(+m[1], +m[2], +m[3]), fmt: 'yyyy-mm-dd' }
  m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t)
  if (m && +m[1] < 24 && +m[2] < 60) return { value: (+m[1] * 3600 + +m[2] * 60 + (m[3] ? +m[3] : 0)) / 86400, fmt: m[3] ? 'hh:mm:ss' : 'hh:mm' }
  return { value: text }
}

// ───────────── формулы ─────────────

let aliases: Map<string, string> | null = null

/** Локализованные имена функций (например СУММ → SUM) */
export function setFunctionAliases(map: Map<string, string>): void {
  aliases = map
}

/** Пропускает литерал в "…" или '…' (удвоенная кавычка внутри — экранирование); возвращает индекс после закрывающей */
function skipQuoted(f: string, i: number): number {
  const q = f[i]
  let j = i + 1
  while (j < f.length && !(f[j] === q && f[j + 1] !== q)) j += f[j] === q ? 2 : 1
  return j + 1
}

/**
 * Приводит формулу к виду движка: названия листов с нелатинскими буквами берутся в кавычки.
 * Для введённых пользователем формул (`localized`) ещё и `;` → `,` и английские имена функций.
 */
export function normalizeFormula(f: string, localized = true): string {
  let out = ''
  let i = 0
  while (i < f.length) {
    const ch = f[i]
    if (ch === '"' || ch === "'") {
      const j = skipQuoted(f, i)
      out += f.slice(i, j)
      i = j
      continue
    }
    if (ch === ';' && localized) {
      out += ','
      i++
      continue
    }
    if (/[\p{L}_]/u.test(ch)) {
      let j = i
      while (j < f.length && /[\p{L}\p{N}_.]/u.test(f[j])) j++
      const word = f.slice(i, j)
      if (f[j] === '!' && /[^\x00-\x7f]/.test(word)) out += `'${word}'`
      else if (localized && aliases && f[j] === '(') out += aliases.get(word.toUpperCase()) ?? word
      else out += word
      i = j
      continue
    }
    out += ch
    i++
  }
  return out
}

const REF = /(?<![\p{L}\p{N}_.$])(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![\p{L}\p{N}_(!])/gu

/** Сдвигает относительные ссылки формулы (как при копировании ячейки на dr строк и dc столбцов) */
export function shiftFormula(f: string, dr: number, dc: number): string {
  if (!dr && !dc) return f
  let out = ''
  let i = 0
  while (i < f.length) {
    if (f[i] === '"' || f[i] === "'") {
      const j = skipQuoted(f, i)
      out += f.slice(i, j)
      i = j
      continue
    }
    let j = i
    while (j < f.length && f[j] !== '"' && f[j] !== "'") j++
    out += f.slice(i, j).replace(REF, (_m, ca: string, col: string, ra: string, row: string) => {
      let c = colIndex(col)
      let r = parseInt(row, 10) - 1
      if (!ca) c += dc
      if (!ra) r += dr
      if (c < 0 || c >= MAX_COLS || r < 0 || r >= MAX_ROWS) return '#REF!'
      return `${ca}${colName(c)}${ra}${r + 1}`
    })
    i = j
  }
  return out
}

// ───────────── ось (ширины / высоты) ─────────────

/** Разреженная ось: размер по умолчанию + переопределения, быстрый поиск позиции и индекса */
export class Axis {
  private over = new Map<number, number>()
  private idxs: number[] = []
  private cum: number[] = []
  private dirty = true
  hidden = new Set<number>()

  constructor(
    public def: number,
    readonly count: number
  ) {}

  get overrides(): Map<number, number> {
    return this.over
  }

  set(i: number, size: number): void {
    if (size === this.def) this.over.delete(i)
    else this.over.set(i, size)
    this.dirty = true
  }

  reset(): void {
    this.over.clear()
    this.hidden.clear()
    this.dirty = true
  }

  touch(): void {
    this.dirty = true
  }

  size(i: number): number {
    if (this.hidden.has(i)) return 0
    return this.over.get(i) ?? this.def
  }

  private build(): void {
    const keys = new Set<number>([...this.over.keys(), ...this.hidden])
    this.idxs = [...keys].sort((a, b) => a - b)
    this.cum = []
    let acc = 0
    for (const k of this.idxs) {
      acc += this.size(k) - this.def
      this.cum.push(acc)
    }
    this.dirty = false
  }

  /** позиция начала элемента i */
  pos(i: number): number {
    if (this.dirty) this.build()
    let lo = 0
    let hi = this.idxs.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (this.idxs[mid] < i) lo = mid + 1
      else hi = mid
    }
    return i * this.def + (lo > 0 ? this.cum[lo - 1] : 0)
  }

  total(): number {
    return this.pos(this.count)
  }

  /** индекс элемента, в который попадает позиция p */
  at(p: number): number {
    if (p <= 0) return 0
    let lo = 0
    let hi = this.count - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.pos(mid) <= p) lo = mid
      else hi = mid - 1
    }
    return lo
  }
}
