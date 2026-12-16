import type { CfRule, CfStyle, SheetMeta, Workbook } from './engine'
import { DetailedCellError } from 'hyperformula'
import { shiftFormula, type Rect } from './model'

export interface CfResult {
  style?: CfStyle
  bg?: string
  bar?: { color: string; ratio: number }
}

interface Stats {
  min: number
  max: number
  mid: number
  counts: Map<string, number>
  top: number
  bottom: number
}

const MAX_STATS_CELLS = 200_000

function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.replace('#', '').padEnd(6, '0').slice(0, 6), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function mix(a: string, b: string, t: number): string {
  const x = hexToRgb(a)
  const y = hexToRgb(b)
  const c = x.map((v, i) => Math.round(v + (y[i] - v) * t))
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

const num = (s: string | undefined): number => parseFloat((s ?? '').replace(',', '.'))

/** Вычисляет условное форматирование для видимых ячеек; статистика по диапазонам кэшируется до следующего изменения книги */
export class CfEngine {
  private version = -1
  private stats = new Map<string, Stats>()
  private exprCache = new Map<string, boolean>()

  constructor(private wb: Workbook) {}

  private reset(): void {
    if (this.version === this.wb.version) return
    this.version = this.wb.version
    this.stats.clear()
    this.exprCache.clear()
  }

  private statsFor(m: SheetMeta, rule: CfRule): Stats {
    const key = `${m.id}:${rule.id}`
    const hit = this.stats.get(key)
    if (hit) return hit
    const nums: number[] = []
    const counts = new Map<string, number>()
    const rg = rule.range
    const used = this.wb.usedRange(m)
    const r2 = Math.min(rg.r2, used.rows - 1)
    const c2 = Math.min(rg.c2, used.cols - 1)
    let budget = MAX_STATS_CELLS
    for (let r = rg.r1; r <= r2 && budget > 0; r++) {
      for (let c = rg.c1; c <= c2 && budget > 0; c++, budget--) {
        const v = this.wb.value(m, r, c)
        if (typeof v === 'number') nums.push(v)
        if (v !== null && v !== undefined && v !== '') {
          const k = String(v instanceof DetailedCellError ? v.value : v).toLowerCase()
          counts.set(k, (counts.get(k) ?? 0) + 1)
        }
      }
    }
    nums.sort((a, b) => a - b)
    const n = Math.max(1, Math.round(num(rule.v1)) || 10)
    const st: Stats = {
      min: nums[0] ?? 0,
      max: nums[nums.length - 1] ?? 0,
      mid: nums.length ? nums[Math.floor((nums.length - 1) / 2)] : 0,
      counts,
      top: nums[Math.max(0, nums.length - n)] ?? 0,
      bottom: nums[Math.min(nums.length - 1, n - 1)] ?? 0
    }
    this.stats.set(key, st)
    return st
  }

  /** Подходящие правила для видимой области */
  rulesFor(m: SheetMeta, view: Rect): CfRule[] {
    this.reset()
    return m.cf.filter((r) => r.range.r1 <= view.r2 && r.range.r2 >= view.r1 && r.range.c1 <= view.c2 && r.range.c2 >= view.c1)
  }

  eval(m: SheetMeta, rules: CfRule[], r: number, c: number, value: unknown, text: string): CfResult | null {
    const out: CfResult = {}
    let hit = false
    for (const rule of rules) {
      const g = rule.range
      if (r < g.r1 || r > g.r2 || c < g.c1 || c > g.c2) continue
      const apply = (): CfResult => {
        hit = true
        return out
      }
      const isNum = typeof value === 'number'
      const isErr = value instanceof DetailedCellError
      const empty = value === null || value === undefined || value === ''
      switch (rule.type) {
        case 'cell': {
          if (empty && rule.op !== 'eq' && rule.op !== 'ne') break
          const a = isNum ? value : String(value ?? '').toLowerCase()
          const n1 = num(rule.v1)
          const n2 = num(rule.v2)
          const b1 = isNum && Number.isFinite(n1) ? n1 : (rule.v1 ?? '').toLowerCase()
          let ok = false
          if (rule.op === 'between') ok = isNum && value >= Math.min(n1, n2) && value <= Math.max(n1, n2)
          else if (typeof a === typeof b1) {
            if (rule.op === 'gt') ok = a > b1
            else if (rule.op === 'lt') ok = a < b1
            else if (rule.op === 'ge') ok = a >= b1
            else if (rule.op === 'le') ok = a <= b1
            else if (rule.op === 'eq') ok = a === b1
            else if (rule.op === 'ne') ok = a !== b1
          } else ok = rule.op === 'ne'
          if (ok) apply().style = { ...out.style, ...rule.style }
          break
        }
        case 'text': {
          const s = text.toLowerCase()
          const q = (rule.v1 ?? '').toLowerCase()
          let ok = false
          if (rule.op === 'contains') ok = s.includes(q)
          else if (rule.op === 'ncontains') ok = !s.includes(q)
          else if (rule.op === 'begins') ok = s.startsWith(q)
          else if (rule.op === 'ends') ok = s.endsWith(q)
          else if (rule.op === 'blank') ok = empty
          else if (rule.op === 'nblank') ok = !empty
          else if (rule.op === 'error') ok = isErr
          if (ok) apply().style = { ...out.style, ...rule.style }
          break
        }
        case 'dup':
        case 'unique': {
          if (empty) break
          const k = String(isErr ? value.value : value).toLowerCase()
          const cnt = this.statsFor(m, rule).counts.get(k) ?? 0
          if (rule.type === 'dup' ? cnt > 1 : cnt === 1) apply().style = { ...out.style, ...rule.style }
          break
        }
        case 'top':
        case 'bottom': {
          if (!isNum) break
          const st = this.statsFor(m, rule)
          if (rule.type === 'top' ? value >= st.top : value <= st.bottom) apply().style = { ...out.style, ...rule.style }
          break
        }
        case 'scale2':
        case 'scale3': {
          if (!isNum || !rule.colors || rule.colors.length < 2) break
          const st = this.statsFor(m, rule)
          const span = st.max - st.min || 1
          const t = Math.min(1, Math.max(0, (value - st.min) / span))
          const cs = rule.colors
          let col: string
          if (rule.type === 'scale3' && cs.length >= 3) col = t < 0.5 ? mix(cs[0], cs[1], t * 2) : mix(cs[1], cs[2], (t - 0.5) * 2)
          else col = mix(cs[0], cs[cs.length - 1], t)
          apply().bg = col
          break
        }
        case 'bar': {
          if (!isNum) break
          const st = this.statsFor(m, rule)
          const span = st.max - Math.min(0, st.min) || 1
          apply().bar = { color: rule.colors?.[0] ?? '#638ec6', ratio: Math.min(1, Math.max(0, (value - Math.min(0, st.min)) / span)) }
          break
        }
        case 'expr': {
          const f = shiftFormula(rule.v1 ?? '', r - g.r1, c - g.c1)
          const key = `${m.id}:${rule.id}:${r}:${c}`
          let ok = this.exprCache.get(key)
          if (ok === undefined) {
            try {
              const res = this.wb.hf.calculateFormula(f.startsWith('=') ? f : `=${f}`, m.id)
              ok = res === true || (typeof res === 'number' && res !== 0)
            } catch {
              ok = false
            }
            this.exprCache.set(key, ok)
          }
          if (ok) apply().style = { ...out.style, ...rule.style }
          break
        }
      }
    }
    return hit ? out : null
  }
}
