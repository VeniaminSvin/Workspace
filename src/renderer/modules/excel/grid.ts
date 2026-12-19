import { h } from '../../core/dom'
import { CfEngine } from './cf'
import { DEFAULT_COL_W, DEFAULT_ROW_H, type Disp, type SheetMeta, type Workbook, type ClipData } from './engine'
import { DEFAULT_FONT, DEFAULT_FS, MAX_COLS, MAX_ROWS, addr, formatNumber, inRect, normRect, rangeStr, rectEq, type Rect, type Style } from './model'

export const HDR_W = 50
export const HDR_H = 24
const PAD = 4
const FILTER_BTN = 16

export type HeaderTarget = 'cell' | 'row' | 'col' | 'corner'

export interface GridEvents {
  select(): void
  editText(text: string): void
  editState(on: boolean): void
  context(e: MouseEvent, target: HeaderTarget): void
  filter(col: number, anchor: DOMRect): void
  zoom(z: number): void
  scrolled(): void
  /** Редактор может перехватить сочетание (Ctrl+B, Ctrl+Z…); true — обработано */
  shortcut(e: KeyboardEvent): boolean
  /** подсказки функций для автодополнения */
  functions(): string[]
  /** вставка/копирование завершены — для сообщений пользователю */
  notify(msg: string): void
}

interface Colors {
  text: string
  grid: string
  cell: string
  hdr: string
  hdrText: string
  hdrBorder: string
  accent: string
  accentSoft: string
  accentHdr: string
  muted: string
}

interface Edit {
  r: number
  c: number
  mode: 'enter' | 'edit'
  pt: { start: number; end: number } | null
  ptCell: { r: number; c: number } | null
  ptRect: Rect | null
}

type Drag =
  | { kind: 'select' }
  | { kind: 'col'; anchor: number }
  | { kind: 'row'; anchor: number }
  | { kind: 'colresize'; c: number; startX: number; start: number; cols: number[] }
  | { kind: 'rowresize'; r: number; startY: number; start: number; rows: number[] }
  | { kind: 'fill'; src: Rect; dest: Rect | null }
  | { kind: 'point'; r: number; c: number }

interface InternalClip {
  clip: ClipData
  tsv: string
  cut: { m: SheetMeta; rect: Rect } | null
}

let internalClip: InternalClip | null = null

const hexToRgba = (hex: string, a: number): string => {
  const v = hex.trim().replace('#', '')
  const n = parseInt(v.length === 3 ? v.replace(/(.)/g, '$1$1') : v.slice(0, 6), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

const luma = (hex: string): number => {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16)
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export class Grid {
  readonly root = h('div', { class: 'xl-grid' })
  readonly overlay = h('div', { class: 'xl-overlay' })
  private scroller = h('div', { class: 'xl-scroller', tabIndex: 0 })
  private sizer = h('div', { class: 'xl-sizer' })
  private canvas = h('canvas', { class: 'xl-canvas' })
  private ctx = this.canvas.getContext('2d')!
  private ta = h('textarea', { class: 'xl-edit', spellcheck: false, rows: 1, hidden: true })
  private sug = h('div', { class: 'xl-sug', hidden: true })

  m!: SheetMeta
  ranges: Rect[] = [{ r1: 0, c1: 0, r2: 0, c2: 0 }]
  active = { r: 0, c: 0 }
  private anchor = { r: 0, c: 0 }
  private focusCell = { r: 0, c: 0 }
  z = 1
  showGrid = true
  copyRect: Rect | null = null
  private edit: Edit | null = null
  private tabAnchor: { r: number; c: number; startCol: number } | null = null
  private drag: Drag | null = null
  private colors!: Colors
  private raf = 0
  private vw = 0
  private vh = 0
  private cf: CfEngine
  private measureCache = new Map<string, number>()
  private filterHits: { x: number; y: number; w: number; h: number; col: number }[] = []
  private fillHandle: { x: number; y: number } | null = null
  private autoScroll = 0
  private lastMouse = { x: 0, y: 0 }
  private sugItems: string[] = []
  private sugIdx = 0
  private ro: ResizeObserver
  private offChange: () => void
  private dpr = 1

  constructor(
    private wb: Workbook,
    private ev: GridEvents
  ) {
    this.cf = new CfEngine(wb)
    this.scroller.append(this.sizer)
    this.root.append(this.scroller, this.canvas, this.overlay, this.ta, this.sug)
    this.scroller.addEventListener('scroll', () => {
      this.placeEditor()
      this.invalidate()
      this.ev.scrolled()
    })
    this.scroller.addEventListener('mousedown', (e) => this.onMouseDown(e))
    this.scroller.addEventListener('dblclick', (e) => this.onDblClick(e))
    this.scroller.addEventListener('contextmenu', (e) => this.onContext(e))
    this.scroller.addEventListener('mousemove', (e) => this.onHover(e))
    this.scroller.addEventListener('keydown', (e) => this.onKeyDown(e))
    this.scroller.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey) return
        e.preventDefault()
        this.setZoom(this.z + (e.deltaY < 0 ? 0.1 : -0.1))
      },
      { passive: false }
    )
    window.addEventListener('mousemove', this.onWinMove)
    window.addEventListener('mouseup', this.onWinUp)
    this.ta.addEventListener('keydown', (e) => this.onEditKey(e))
    this.ta.addEventListener('input', () => this.onEditInput())
    this.ta.addEventListener('blur', () => {
      setTimeout(() => {
        if (this.edit && document.activeElement !== this.ta && !this.root.contains(document.activeElement) && !document.activeElement?.closest('.xl-formula')) this.commitEdit('none')
      }, 0)
    })
    this.ro = new ResizeObserver(() => this.resize())
    this.ro.observe(this.root)
    this.offChange = wb.onChange(() => {
      this.updateSizer()
      this.invalidate()
    })
    this.refreshTheme()
  }

  destroy(): void {
    this.ro.disconnect()
    this.offChange()
    cancelAnimationFrame(this.raf)
    clearInterval(this.autoScroll)
    window.removeEventListener('mousemove', this.onWinMove)
    window.removeEventListener('mouseup', this.onWinUp)
  }

  // ───────────── размеры / тема ─────────────

  refreshTheme(): void {
    const cs = getComputedStyle(this.root)
    const v = (n: string): string => cs.getPropertyValue(n).trim()
    const accent = v('--accent') || '#2563eb'
    this.colors = {
      text: v('--text') || '#1f2328',
      grid: v('--border') || '#dcdfe6',
      cell: v('--surface') || '#fff',
      hdr: v('--surface-2') || '#f3f4f7',
      hdrText: v('--muted') || '#6b7280',
      hdrBorder: v('--border-strong') || '#c5cad4',
      accent,
      accentSoft: hexToRgba(accent, 0.13),
      accentHdr: hexToRgba(accent, 0.2),
      muted: v('--muted') || '#6b7280'
    }
    this.measureCache.clear()
    this.invalidate()
  }

  resize(): void {
    const w = this.scroller.clientWidth
    const hh = this.scroller.clientHeight
    if (!w || !hh) {
      this.canvas.width = this.canvas.height = 0
      return
    }
    this.vw = w
    this.vh = hh
    this.dpr = window.devicePixelRatio || 1
    this.canvas.width = Math.round(w * this.dpr)
    this.canvas.height = Math.round(hh * this.dpr)
    this.canvas.style.width = `${w}px`
    this.canvas.style.height = `${hh}px`
    this.invalidate()
  }

  setSheet(m: SheetMeta, view?: { sx: number; sy: number; ranges?: Rect[]; active?: { r: number; c: number }; z?: number }): void {
    if (this.edit) this.commitEdit('none')
    this.m = m
    this.copyRect = null
    if (view?.z) this.z = view.z
    this.ranges = view?.ranges ?? [{ r1: 0, c1: 0, r2: 0, c2: 0 }]
    this.active = view?.active ?? { r: 0, c: 0 }
    this.anchor = { ...this.active }
    this.focusCell = { ...this.active }
    this.updateSizer()
    this.scroller.scrollLeft = view?.sx ?? 0
    this.scroller.scrollTop = view?.sy ?? 0
    this.ev.select()
    this.invalidate()
  }

  viewState(): { sx: number; sy: number; ranges: Rect[]; active: { r: number; c: number }; z: number } {
    return { sx: this.scroller.scrollLeft, sy: this.scroller.scrollTop, ranges: this.ranges.map((r) => ({ ...r })), active: { ...this.active }, z: this.z }
  }

  setZoom(z: number): void {
    const nz = Math.min(3, Math.max(0.4, Math.round(z * 10) / 10))
    if (nz === this.z) return
    const sx = this.scroller.scrollLeft / this.z
    const sy = this.scroller.scrollTop / this.z
    this.z = nz
    this.updateSizer()
    this.scroller.scrollLeft = sx * nz
    this.scroller.scrollTop = sy * nz
    this.placeEditor()
    this.invalidate()
    this.ev.zoom(nz)
  }

  private updateSizer(): void {
    if (!this.m) return
    this.sizer.style.width = `${HDR_W + this.m.cols.total() * this.z}px`
    this.sizer.style.height = `${HDR_H + this.m.rows.total() * this.z}px`
  }

  invalidate(): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      this.draw()
    })
  }

  focus(): void {
    if (this.edit) this.ta.focus()
    else this.scroller.focus({ preventScroll: true })
  }

  get scrollX(): number {
    return this.scroller.scrollLeft
  }

  get scrollY(): number {
    return this.scroller.scrollTop
  }

  get editing(): boolean {
    return !!this.edit
  }

  // ───────────── геометрия ─────────────

  private colX(c: number): number {
    return this.m.cols.pos(c) * this.z
  }

  private rowY(r: number): number {
    return this.m.rows.pos(r) * this.z
  }

  private colW(c: number): number {
    return this.m.cols.size(c) * this.z
  }

  private rowH(r: number): number {
    return this.m.rows.size(r) * this.z
  }

  private frozen(): { fw: number; fh: number } {
    return { fw: this.colX(this.m.freezeC), fh: this.rowY(this.m.freezeR) }
  }

  /** Экранная позиция левого края столбца (в рамках области: прокручиваемая или закреплённая) */
  private sxOf(c: number, scrolling: boolean): number {
    return HDR_W + this.colX(c) - (scrolling ? this.scroller.scrollLeft : 0)
  }

  private syOf(r: number, scrolling: boolean): number {
    return HDR_H + this.rowY(r) - (scrolling ? this.scroller.scrollTop : 0)
  }

  private colAtX(x: number): number {
    const { fw } = this.frozen()
    const sheetX = x < HDR_W + fw && this.m.freezeC ? x - HDR_W : x - HDR_W + this.scroller.scrollLeft
    return Math.min(MAX_COLS - 1, Math.max(0, this.m.cols.at(sheetX / this.z)))
  }

  private rowAtY(y: number): number {
    const { fh } = this.frozen()
    const sheetY = y < HDR_H + fh && this.m.freezeR ? y - HDR_H : y - HDR_H + this.scroller.scrollTop
    return Math.min(MAX_ROWS - 1, Math.max(0, this.m.rows.at(sheetY / this.z)))
  }

  /** Прямоугольник ячейки (с учётом объединения) на экране для указанной области */
  private cellBox(r: number, c: number, sx: boolean, sy: boolean): { x: number; y: number; w: number; h: number; merge: Rect | null } {
    const mg = this.wb.mergeAt(this.m, r, c)
    const r1 = mg ? mg.r1 : r
    const c1 = mg ? mg.c1 : c
    const r2 = mg ? mg.r2 : r
    const c2 = mg ? mg.c2 : c
    const x = this.sxOf(c1, sx)
    const y = this.syOf(r1, sy)
    return { x, y, w: this.colX(c2 + 1) - this.colX(c1), h: this.rowY(r2 + 1) - this.rowY(r1), merge: mg }
  }

  /** Экранный прямоугольник ячейки без привязки к области: в текущей видимой позиции */
  cellScreenRect(r: number, c: number): { x: number; y: number; w: number; h: number } {
    const scX = c >= this.m.freezeC
    const scY = r >= this.m.freezeR
    const b = this.cellBox(r, c, scX, scY)
    return { x: b.x, y: b.y, w: b.w, h: b.h }
  }

  private rangeBox(rg: Rect, sx: boolean, sy: boolean): { x: number; y: number; w: number; h: number } {
    return {
      x: this.sxOf(rg.c1, sx),
      y: this.syOf(rg.r1, sy),
      w: Math.min(this.colX(rg.c2 + 1) - this.colX(rg.c1), 5e6),
      h: Math.min(this.rowY(rg.r2 + 1) - this.rowY(rg.r1), 5e6)
    }
  }

  ensureVisible(r: number, c: number): void {
    const { fw, fh } = this.frozen()
    const sc = this.scroller
    if (c >= this.m.freezeC) {
      const x = this.colX(c)
      const w = this.colW(c)
      const left = fw + sc.scrollLeft
      const right = sc.scrollLeft + this.vw - HDR_W
      if (x < left) sc.scrollLeft = x - fw
      else if (x + w > right) sc.scrollLeft = x + w - this.vw + HDR_W
    }
    if (r >= this.m.freezeR) {
      const y = this.rowY(r)
      const hh = this.rowH(r)
      const top = fh + sc.scrollTop
      const bottom = sc.scrollTop + this.vh - HDR_H
      if (y < top) sc.scrollTop = y - fh
      else if (y + hh > bottom) sc.scrollTop = y + hh - this.vh + HDR_H
    }
  }

  // ───────────── отрисовка ─────────────

  private fontOf(s: Style, extra = 1): string {
    const px = (s.fs ?? DEFAULT_FS) * (96 / 72) * this.z * extra
    return `${s.i ? 'italic ' : ''}${s.b ? '700 ' : '400 '}${px.toFixed(2)}px "${s.ff ?? DEFAULT_FONT}", Carlito, "Segoe UI", Arial, sans-serif`
  }

  private measure(font: string, text: string): number {
    const k = `${font}|${text}`
    let w = this.measureCache.get(k)
    if (w === undefined) {
      if (this.measureCache.size > 30000) this.measureCache.clear()
      this.ctx.font = font
      w = this.ctx.measureText(text).width
      this.measureCache.set(k, w)
    }
    return w
  }

  /** Строки текста с переносом по словам */
  private wrapText(text: string, font: string, maxW: number): string[] {
    const out: string[] = []
    for (const para of text.split('\n')) {
      if (this.measure(font, para) <= maxW) {
        out.push(para)
        continue
      }
      let line = ''
      for (const word of para.split(/(\s+)/)) {
        const tryLine = line + word
        if (this.measure(font, tryLine) <= maxW || !line) {
          line = tryLine
          if (this.measure(font, line) > maxW) {
            let cur = ''
            for (const ch of line) {
              if (this.measure(font, cur + ch) > maxW && cur) {
                out.push(cur)
                cur = ch
              } else cur += ch
            }
            line = cur
          }
        } else {
          out.push(line.trimEnd())
          line = word.trimStart()
        }
      }
      out.push(line)
    }
    return out
  }

  /** Высота строки текста для автоподбора */
  fitHeight(r: number): number {
    const m = this.m
    const used = this.wb.usedRange(m)
    let need = DEFAULT_ROW_H
    this.ctx.save()
    for (let c = 0; c < used.cols; c++) {
      const st = this.wb.styleAt(m, r, c)
      const px = (st.fs ?? DEFAULT_FS) * (96 / 72)
      let lines = 1
      if (st.wrap) {
        const d = this.wb.display(m, r, c)
        if (!d.t) continue
        const mg = this.wb.mergeAt(m, r, c)
        const wcol = mg ? m.cols.pos(mg.c2 + 1) - m.cols.pos(mg.c1) : m.cols.size(c)
        lines = this.wrapText(d.t, this.fontOf(st, 1 / this.z), Math.max(10, wcol - PAD * 2 - (st.ind ?? 0) * 9)).length
      }
      need = Math.max(need, Math.ceil(lines * px * 1.25 + 5))
    }
    this.ctx.restore()
    return need
  }

  /** Ширина столбца по содержимому */
  fitWidth(c: number): number {
    const m = this.m
    const used = this.wb.usedRange(m)
    let w = 0
    this.ctx.save()
    for (let r = 0; r < used.rows; r++) {
      const d = this.wb.display(m, r, c)
      if (!d.t) continue
      const st = this.wb.styleAt(m, r, c)
      const f = this.fontOf(st, 1 / this.z)
      const lines = st.wrap ? d.t.split('\n') : [d.t.replace(/\n/g, ' ')]
      for (const ln of lines) w = Math.max(w, this.measure(f, ln) + PAD * 2 + (st.ind ?? 0) * 9 + (m.filter && r === m.filter.rect.r1 && c >= m.filter.rect.c1 && c <= m.filter.rect.c2 ? FILTER_BTN : 0))
    }
    this.ctx.restore()
    return Math.max(24, Math.min(600, Math.ceil(w) + 2))
  }

  private draw(): void {
    if (!this.m || !this.vw) return
    const ctx = this.ctx
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    const { fw, fh } = this.frozen()
    const W = this.vw
    const H = this.vh
    ctx.fillStyle = this.colors.cell
    ctx.fillRect(0, 0, W, H)
    this.filterHits = []
    this.fillHandle = null

    const m = this.m
    const sx = this.scroller.scrollLeft
    const sy = this.scroller.scrollTop
    const ca = Math.max(m.freezeC, m.cols.at((fw + sx) / this.z))
    const cb = m.cols.at((W - HDR_W + sx) / this.z)
    const ra = Math.max(m.freezeR, m.rows.at((fh + sy) / this.z))
    const rb = m.rows.at((H - HDR_H + sy) / this.z)

    const view: Rect = { r1: 0, c1: 0, r2: rb, c2: cb }
    const rules = this.cf.rulesFor(m, view)
    const regions: { sx: boolean; sy: boolean; x0: number; x1: number; y0: number; y1: number; r1: number; r2: number; c1: number; c2: number }[] = []
    for (const scY of [false, true]) {
      for (const scX of [false, true]) {
        if (!scX && !m.freezeC) continue
        if (!scY && !m.freezeR) continue
        regions.push({
          sx: scX,
          sy: scY,
          x0: scX ? HDR_W + fw : HDR_W,
          x1: scX ? W : HDR_W + fw,
          y0: scY ? HDR_H + fh : HDR_H,
          y1: scY ? H : HDR_H + fh,
          r1: scY ? ra : 0,
          r2: scY ? rb : m.freezeR - 1,
          c1: scX ? ca : 0,
          c2: scX ? cb : m.freezeC - 1
        })
      }
    }
    for (const rg of regions) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(rg.x0, rg.y0, Math.max(0, rg.x1 - rg.x0), Math.max(0, rg.y1 - rg.y0))
      ctx.clip()
      this.drawRegion(rg, rules)
      this.drawSelection(rg)
      ctx.restore()
    }
    // линии закрепления
    if (m.freezeC || m.freezeR) {
      ctx.strokeStyle = this.colors.hdrBorder
      ctx.lineWidth = 2
      ctx.beginPath()
      if (m.freezeC) {
        ctx.moveTo(HDR_W + fw, HDR_H)
        ctx.lineTo(HDR_W + fw, H)
      }
      if (m.freezeR) {
        ctx.moveTo(HDR_W, HDR_H + fh)
        ctx.lineTo(W, HDR_H + fh)
      }
      ctx.stroke()
    }
    this.drawHeaders(ca, cb, ra, rb)
    if (this.edit) this.placeEditor()
  }

  private drawHeaders(ca: number, cb: number, ra: number, rb: number): void {
    const ctx = this.ctx
    const m = this.m
    const { fw, fh } = this.frozen()
    const col = this.colors
    ctx.font = `${12 * Math.min(1, Math.max(0.85, this.z))}px "Segoe UI", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const selCols = (c: number): boolean => this.ranges.some((g) => c >= g.c1 && c <= g.c2)
    const selRows = (r: number): boolean => this.ranges.some((g) => r >= g.r1 && r <= g.r2)
    const fullCol = (c: number): boolean => this.ranges.some((g) => c >= g.c1 && c <= g.c2 && g.r1 === 0 && g.r2 === MAX_ROWS - 1)
    const fullRow = (r: number): boolean => this.ranges.some((g) => r >= g.r1 && r <= g.r2 && g.c1 === 0 && g.c2 === MAX_COLS - 1)

    const colBand = (scrolling: boolean, c1: number, c2: number, x0: number, x1: number): void => {
      ctx.save()
      ctx.beginPath()
      ctx.rect(x0, 0, Math.max(0, x1 - x0), HDR_H)
      ctx.clip()
      ctx.fillStyle = col.hdr
      ctx.fillRect(x0, 0, x1 - x0, HDR_H)
      for (let c = c1; c <= c2; c++) {
        const w = this.colW(c)
        if (!w) continue
        const x = this.sxOf(c, scrolling)
        if (selCols(c)) {
          ctx.fillStyle = fullCol(c) ? col.accent : col.accentHdr
          ctx.fillRect(x, 0, w, HDR_H)
        }
        ctx.fillStyle = fullCol(c) ? '#fff' : selCols(c) ? col.accent : col.hdrText
        ctx.fillText(addr(0, c).replace(/\d+/, ''), x + w / 2, HDR_H / 2 + 1)
        ctx.fillStyle = col.hdrBorder
        ctx.fillRect(x + w - 1, 0, 1, HDR_H)
      }
      ctx.restore()
    }
    const rowBand = (scrolling: boolean, r1: number, r2: number, y0: number, y1: number): void => {
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, y0, HDR_W, Math.max(0, y1 - y0))
      ctx.clip()
      ctx.fillStyle = col.hdr
      ctx.fillRect(0, y0, HDR_W, y1 - y0)
      for (let r = r1; r <= r2; r++) {
        const hh = this.rowH(r)
        if (!hh) continue
        const y = this.syOf(r, scrolling)
        if (selRows(r)) {
          ctx.fillStyle = fullRow(r) ? col.accent : col.accentHdr
          ctx.fillRect(0, y, HDR_W, hh)
        }
        ctx.fillStyle = fullRow(r) ? '#fff' : selRows(r) ? col.accent : col.hdrText
        ctx.fillText(String(r + 1), HDR_W / 2, y + hh / 2 + 1)
        ctx.fillStyle = col.hdrBorder
        ctx.fillRect(0, y + hh - 1, HDR_W, 1)
      }
      ctx.restore()
    }
    if (m.freezeC) colBand(false, 0, m.freezeC - 1, HDR_W, HDR_W + fw)
    colBand(true, ca, cb, HDR_W + fw, this.vw)
    if (m.freezeR) rowBand(false, 0, m.freezeR - 1, HDR_H, HDR_H + fh)
    rowBand(true, ra, rb, HDR_H + fh, this.vh)
    ctx.fillStyle = col.hdr
    ctx.fillRect(0, 0, HDR_W, HDR_H)
    ctx.fillStyle = col.hdrBorder
    ctx.fillRect(0, HDR_H - 1, this.vw, 1)
    ctx.fillRect(HDR_W - 1, 0, 1, this.vh)
    // треугольник «выделить всё»
    ctx.fillStyle = col.hdrBorder
    ctx.beginPath()
    ctx.moveTo(HDR_W - 6, HDR_H - 14)
    ctx.lineTo(HDR_W - 6, HDR_H - 6)
    ctx.lineTo(HDR_W - 14, HDR_H - 6)
    ctx.closePath()
    ctx.fill()
  }

  private drawRegion(
    rg: { sx: boolean; sy: boolean; x0: number; x1: number; y0: number; y1: number; r1: number; r2: number; c1: number; c2: number },
    rules: ReturnType<CfEngine['rulesFor']>
  ): void {
    const ctx = this.ctx
    const m = this.m
    const col = this.colors
    const { r1, r2, c1, c2 } = rg
    if (r2 < r1 || c2 < c1) return
    const xs: number[] = []
    const ys: number[] = []
    let x = this.sxOf(c1, rg.sx)
    for (let c = c1; c <= c2 + 1; c++) {
      xs.push(x)
      x += this.colW(c)
    }
    let y = this.syOf(r1, rg.sy)
    for (let r = r1; r <= r2 + 1; r++) {
      ys.push(y)
      y += this.rowH(r)
    }

    // сетка
    if (this.showGrid) {
      ctx.strokeStyle = col.grid
      ctx.lineWidth = 1
      ctx.beginPath()
      for (let i = 1; i < xs.length; i++) {
        const px = Math.round(xs[i]) - 0.5
        ctx.moveTo(px, rg.y0)
        ctx.lineTo(px, rg.y1)
      }
      for (let i = 1; i < ys.length; i++) {
        const py = Math.round(ys[i]) - 0.5
        ctx.moveTo(rg.x0, py)
        ctx.lineTo(rg.x1, py)
      }
      ctx.stroke()
    }

    // объединённые ячейки в видимой части
    const merges = m.merges.filter((g) => g.r1 <= r2 && g.r2 >= r1 && g.c1 <= c2 && g.c2 >= c1)
    const covered = new Set<number>()
    for (const g of merges) {
      for (let r = Math.max(g.r1, r1); r <= Math.min(g.r2, r2); r++) {
        for (let c = Math.max(g.c1, c1); c <= Math.min(g.c2, c2); c++) if (r !== g.r1 || c !== g.c1) covered.add(r * MAX_COLS + c)
      }
    }
    const used = this.wb.usedRange(m)
    const hasData = (r: number, c: number): boolean => r < used.rows && c < used.cols

    interface Cell {
      r: number
      c: number
      x: number
      y: number
      w: number
      h: number
      st: Style
      d: Disp
      bg?: string
      color: string
      bar?: { color: string; ratio: number }
      mg: Rect | null
    }
    const cells: Cell[] = []
    const visit = (r: number, c: number, mg: Rect | null): void => {
      const st0 = this.wb.styleAt(m, r, c)
      const dataCell = hasData(r, c) || mg
      const d: Disp = dataCell ? this.wb.display(m, r, c) : { t: '', kind: '', v: null }
      let st = st0
      let bg = st.bg
      let color = st.color
      let bar: Cell['bar']
      if (rules.length) {
        const res = this.cf.eval(m, rules, r, c, d.v === null ? null : d.kind === 'e' ? this.wb.value(m, r, c) : d.v, d.t)
        if (res) {
          if (res.style) {
            st = { ...st, ...(res.style.b ? { b: 1 as const } : {}), ...(res.style.i ? { i: 1 as const } : {}), ...(res.style.st ? { st: 1 as const } : {}) }
            if (res.style.bg) bg = res.style.bg
            if (res.style.color) color = res.style.color
          }
          if (res.bg) bg = res.bg
          bar = res.bar
        }
      }
      if (!color) color = bg && luma(bg) > 0.55 ? '#000000' : bg ? (luma(bg) < 0.4 ? '#ffffff' : col.text) : col.text
      if (!bg && !d.t && !bar && !st.bt && !st.br && !st.bb && !st.bl && !mg) return
      const b = this.cellBox(r, c, rg.sx, rg.sy)
      cells.push({ r, c, x: b.x, y: b.y, w: b.w, h: b.h, st, d, bg, color, bar, mg })
    }
    for (let r = r1; r <= r2; r++) {
      if (!this.rowH(r)) continue
      for (let c = c1; c <= c2; c++) {
        if (!this.colW(c) || covered.has(r * MAX_COLS + c)) continue
        const mg = merges.find((g) => g.r1 === r && g.c1 === c) ?? null
        visit(r, c, mg)
      }
    }
    // объединения, чей якорь за пределами видимой части
    for (const g of merges) {
      if (g.r1 < r1 || g.c1 < c1) {
        if (!cells.some((cc) => cc.mg === g)) visit(g.r1, g.c1, g)
      }
    }

    // фон
    for (const cell of cells) {
      if (cell.mg && !cell.bg) {
        ctx.fillStyle = col.cell
        ctx.fillRect(cell.x, cell.y, cell.w, cell.h)
      }
      if (cell.bg) {
        ctx.fillStyle = cell.bg
        ctx.fillRect(cell.x, cell.y, cell.w, cell.h)
      }
      if (cell.bar) {
        ctx.fillStyle = cell.bar.color
        ctx.globalAlpha = 0.75
        ctx.fillRect(cell.x + 2, cell.y + 3, Math.max(1, (cell.w - 4) * cell.bar.ratio), cell.h - 6)
        ctx.globalAlpha = 1
      }
    }
    // текст
    ctx.textBaseline = 'middle'
    for (const cell of cells) {
      if (cell.d.t) this.drawText(cell, rg, used)
    }
    // границы
    for (const cell of cells) {
      const s = cell.st
      const auto = s.bg || cell.bg ? undefined : this.colors.text
      if (s.bt) this.line(s.bt, cell.x, cell.y, cell.x + cell.w, cell.y, auto)
      if (s.bb) this.line(s.bb, cell.x, cell.y + cell.h, cell.x + cell.w, cell.y + cell.h, auto)
      if (s.bl) this.line(s.bl, cell.x, cell.y, cell.x, cell.y + cell.h, auto)
      if (s.br) this.line(s.br, cell.x + cell.w, cell.y, cell.x + cell.w, cell.y + cell.h, auto)
    }
    // кнопки автофильтра
    if (m.filter) {
      const f = m.filter.rect
      if (f.r1 >= r1 && f.r1 <= r2) {
        for (let c = Math.max(f.c1, c1); c <= Math.min(f.c2, c2); c++) {
          const b = this.cellBox(f.r1, c, rg.sx, rg.sy)
          const bx = b.x + b.w - FILTER_BTN - 1
          const by = b.y + b.h - FILTER_BTN - 1
          this.drawFilterBtn(bx, by, m.filter.cols.has(c))
          this.filterHits.push({ x: bx, y: by, w: FILTER_BTN, h: FILTER_BTN, col: c })
        }
      }
    }
  }

  private line(b: { s: string; c: string }, x1: number, y1: number, x2: number, y2: number, auto?: string): void {
    const ctx = this.ctx
    ctx.strokeStyle = auto && b.c.toLowerCase() === '#000000' ? auto : b.c
    ctx.lineWidth = b.s === 'thick' ? 3 : b.s === 'medium' ? 2 : 1
    ctx.setLineDash(b.s === 'dashed' ? [4, 3] : b.s === 'dotted' || b.s === 'hair' ? [1.5, 2] : [])
    ctx.beginPath()
    const o = ctx.lineWidth % 2 ? 0.5 : 0
    ctx.moveTo(Math.round(x1) + (x1 === x2 ? o : 0) - (x1 === x2 ? 0 : 0), Math.round(y1) + (y1 === y2 ? o : 0))
    ctx.lineTo(Math.round(x2) + (x1 === x2 ? o : 0), Math.round(y2) + (y1 === y2 ? o : 0))
    ctx.stroke()
    ctx.setLineDash([])
  }

  private drawFilterBtn(x: number, y: number, active: boolean): void {
    const ctx = this.ctx
    ctx.fillStyle = this.colors.cell
    ctx.strokeStyle = active ? this.colors.accent : this.colors.hdrBorder
    ctx.lineWidth = 1
    ctx.fillRect(x + 0.5, y + 0.5, FILTER_BTN - 1, FILTER_BTN - 1)
    ctx.strokeRect(x + 0.5, y + 0.5, FILTER_BTN - 1, FILTER_BTN - 1)
    ctx.fillStyle = active ? this.colors.accent : this.colors.muted
    ctx.beginPath()
    if (active) {
      ctx.moveTo(x + 3, y + 4)
      ctx.lineTo(x + 13, y + 4)
      ctx.lineTo(x + 9, y + 9)
      ctx.lineTo(x + 9, y + 13)
      ctx.lineTo(x + 7, y + 12)
      ctx.lineTo(x + 7, y + 9)
    } else {
      ctx.moveTo(x + 4, y + 6)
      ctx.lineTo(x + 12, y + 6)
      ctx.lineTo(x + 8, y + 11)
    }
    ctx.closePath()
    ctx.fill()
  }

  private isEmpty(r: number, c: number, used: { rows: number; cols: number }): boolean {
    if (r >= used.rows || c >= used.cols) return true
    if (this.wb.mergeAt(this.m, r, c)) return false
    return this.wb.raw(this.m, r, c) === null
  }

  private drawText(
    cell: { r: number; c: number; x: number; y: number; w: number; h: number; st: Style; d: Disp; color: string },
    rg: { x0: number; x1: number; y0: number; y1: number },
    used: { rows: number; cols: number }
  ): void {
    const ctx = this.ctx
    const { st, d } = cell
    const font = this.fontOf(st)
    ctx.font = font
    ctx.fillStyle = cell.color
    const pad = PAD * this.z
    const ha = st.ha ?? (d.kind === 'n' ? 'right' : d.kind === 'b' || d.kind === 'e' ? 'center' : 'left')
    const ind = (st.ind ?? 0) * 9 * this.z
    const availW = cell.w - pad * 2 - ind
    let text = d.t
    const px = (st.fs ?? DEFAULT_FS) * (96 / 72) * this.z
    const lineH = px * 1.25
    let lines: string[]

    if (st.wrap && d.kind !== 'n') lines = this.wrapText(text, font, Math.max(4, availW))
    else {
      text = text.replace(/\n/g, ' ')
      if (d.kind === 'n') {
        let w = this.measure(font, text)
        if (w > availW) {
          const v = d.v as number
          if (!st.fmt || st.fmt === 'General') {
            for (let p = 10; p >= 1 && w > availW; p--) {
              text = formatNumber(Number(v.toPrecision(p)), st.fmt, this.wb.locale)
              w = this.measure(font, text)
            }
            if (w > availW) {
              text = v.toExponential(Math.max(0, 2)).replace('e+', 'E+').replace('e-', 'E-')
              w = this.measure(font, text)
            }
          }
          if (w > availW) {
            text = '#'.repeat(Math.max(1, Math.floor(availW / Math.max(1, this.measure(font, '#')))))
          }
        }
      }
      lines = [text]
    }

    const total = lines.length * lineH
    const va = st.va ?? 'bottom'
    const y0 = va === 'top' ? cell.y + 2 * this.z : va === 'middle' ? cell.y + (cell.h - total) / 2 : cell.y + cell.h - total - 2 * this.z

    let clipX = cell.x
    let clipW = cell.w
    const wide = !st.wrap && d.kind === 's' ? this.measure(font, lines[0]) + pad * 2 + ind : 0
    if (wide > cell.w) {
      const mg = this.wb.mergeAt(this.m, cell.r, cell.c)
      const rEnd = mg ? mg.c2 : cell.c
      const cStart = mg ? mg.c1 : cell.c
      let extR = 0
      let extL = 0
      const need = wide - cell.w
      if (ha !== 'right') {
        for (let c = rEnd + 1, n = 0; c < Math.min(MAX_COLS, rEnd + 60) && extR < (ha === 'center' ? need / 2 : need) && n < 60; c++, n++) {
          if (!this.isEmpty(cell.r, c, used)) break
          extR += this.colW(c)
        }
      }
      if (ha !== 'left') {
        for (let c = cStart - 1, n = 0; c >= 0 && extL < (ha === 'center' ? need / 2 : need) && n < 60; c--, n++) {
          if (!this.isEmpty(cell.r, c, used)) break
          extL += this.colW(c)
        }
      }
      clipX = cell.x - extL
      clipW = cell.w + extL + extR
    }
    const needsClip = this.measure(font, lines.reduce((a, b) => (a.length > b.length ? a : b), '')) > availW || lines.length * lineH > cell.h || wide > cell.w
    if (needsClip) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(Math.max(clipX, rg.x0), Math.max(cell.y, rg.y0), Math.min(clipW, rg.x1 - Math.max(clipX, rg.x0)), cell.h)
      ctx.clip()
    }
    ctx.textAlign = ha
    const tx = ha === 'left' ? cell.x + pad + ind : ha === 'right' ? cell.x + cell.w - pad : cell.x + cell.w / 2
    for (let i = 0; i < lines.length; i++) {
      const ly = y0 + (i + 0.5) * lineH
      ctx.fillText(lines[i], tx, ly)
      if (st.u || st.st) {
        const w = this.measure(font, lines[i])
        const lx = ha === 'left' ? tx : ha === 'right' ? tx - w : tx - w / 2
        ctx.fillRect(lx, st.u ? ly + px * 0.45 : ly, w, Math.max(1, px / 14))
      }
    }
    if (needsClip) ctx.restore()
  }

  private drawSelection(rg: { sx: boolean; sy: boolean; x0: number; x1: number; y0: number; y1: number }): void {
    const ctx = this.ctx
    const col = this.colors
    const a = this.active
    // прямоугольник копирования
    if (this.copyRect) {
      const b = this.rangeBox(this.copyRect, rg.sx, rg.sy)
      ctx.strokeStyle = col.accent
      ctx.lineWidth = 2
      ctx.setLineDash([5, 4])
      ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2)
      ctx.setLineDash([])
    }
    // обычное выделение
    if (!this.edit) {
      const activeBox = this.cellBox(a.r, a.c, rg.sx, rg.sy)
      for (const g of this.ranges) {
        const single = g.r1 === g.r2 && g.c1 === g.c2
        const mgActive = activeBox.merge && rectEq(activeBox.merge, g)
        if (!single && !mgActive) {
          const b = this.rangeBox(g, rg.sx, rg.sy)
          const p = new Path2D()
          p.rect(b.x, b.y, b.w, b.h)
          if (inRect(g, a.r, a.c)) p.rect(activeBox.x, activeBox.y, activeBox.w, activeBox.h)
          ctx.fillStyle = col.accentSoft
          ctx.fill(p, 'evenodd')
          ctx.strokeStyle = col.accent
          ctx.lineWidth = 1.5
          ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1)
        }
      }
      ctx.strokeStyle = col.accent
      ctx.lineWidth = 2
      ctx.strokeRect(activeBox.x + 1, activeBox.y + 1, activeBox.w - 2, activeBox.h - 2)
      // маркер заполнения
      const last = this.ranges[this.ranges.length - 1]
      const lb = this.rangeBox(last, rg.sx, rg.sy)
      const hx = lb.x + lb.w - 4
      const hy = lb.y + lb.h - 4
      if (hx > rg.x0 && hx < rg.x1 && hy > rg.y0 && hy < rg.y1 && last.r2 < MAX_ROWS - 1 && last.c2 < MAX_COLS - 1) {
        ctx.fillStyle = col.accent
        ctx.fillRect(hx - 1, hy - 1, 7, 7)
        ctx.strokeStyle = col.cell
        ctx.lineWidth = 1
        ctx.strokeRect(hx - 0.5, hy - 0.5, 7, 7)
        this.fillHandle = { x: hx + 2.5, y: hy + 2.5 }
      }
    } else if (this.edit) {
      const b = this.cellBox(this.edit.r, this.edit.c, rg.sx, rg.sy)
      ctx.strokeStyle = col.accent
      ctx.lineWidth = 2
      ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2)
    }
    // предпросмотр заполнения
    if (this.drag?.kind === 'fill' && this.drag.dest) {
      const b = this.rangeBox(this.drag.dest, rg.sx, rg.sy)
      ctx.strokeStyle = col.text
      ctx.lineWidth = 1
      ctx.setLineDash([4, 3])
      ctx.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1)
      ctx.setLineDash([])
    }
    // подсветка ссылки при вводе формулы
    if (this.edit?.ptCell) {
      const p = this.edit.ptCell
      const b = this.edit.ptRect ? this.rangeBox(this.edit.ptRect, rg.sx, rg.sy) : this.cellBox(p.r, p.c, rg.sx, rg.sy)
      ctx.strokeStyle = '#d6453d'
      ctx.lineWidth = 2
      ctx.setLineDash([4, 3])
      ctx.strokeRect(b.x + 1, b.y + 1, b.w - 2, b.h - 2)
      ctx.setLineDash([])
    }
  }

  // ───────────── выделение ─────────────

  private expandMerges(rect: Rect): Rect {
    let rc = normRect(rect)
    let changed = true
    while (changed) {
      changed = false
      for (const g of this.m.merges) {
        if (g.r1 <= rc.r2 && g.r2 >= rc.r1 && g.c1 <= rc.c2 && g.c2 >= rc.c1) {
          const n = { r1: Math.min(rc.r1, g.r1), c1: Math.min(rc.c1, g.c1), r2: Math.max(rc.r2, g.r2), c2: Math.max(rc.c2, g.c2) }
          if (!rectEq(n, rc)) {
            rc = n
            changed = true
          }
        }
      }
    }
    return rc
  }

  /** Установить выделение (одиночное или добавить диапазон) */
  select(anchor: { r: number; c: number }, focus: { r: number; c: number }, add = false, activeCell?: { r: number; c: number }): void {
    const rect = this.expandMerges({ r1: anchor.r, c1: anchor.c, r2: focus.r, c2: focus.c })
    if (add) this.ranges.push(rect)
    else this.ranges = [rect]
    this.anchor = { ...anchor }
    this.focusCell = { ...focus }
    const act = activeCell ?? (add || rect.r1 !== rect.r2 || rect.c1 !== rect.c2 ? { r: anchor.r, c: anchor.c } : { r: anchor.r, c: anchor.c })
    const mg = this.wb.mergeAt(this.m, act.r, act.c)
    this.active = mg ? { r: mg.r1, c: mg.c1 } : act
    this.copyHighlightKeep()
    this.ev.select()
    this.invalidate()
  }

  private copyHighlightKeep(): void {
    // рамка копирования остаётся до Esc или изменения данных
  }

  selectRect(rect: Rect, active?: { r: number; c: number }): void {
    const rc = this.expandMerges(rect)
    this.ranges = [rc]
    this.anchor = { r: rc.r1, c: rc.c1 }
    this.focusCell = { r: rc.r2, c: rc.c2 }
    this.active = active ?? { r: rc.r1, c: rc.c1 }
    this.ensureVisible(this.active.r, this.active.c)
    this.ev.select()
    this.invalidate()
  }

  get range(): Rect {
    return this.ranges[this.ranges.length - 1]
  }

  private moveBy(dr: number, dc: number, extend: boolean, jump: boolean): void {
    const used = this.wb.usedRange(this.m)
    const base = extend ? this.focusCell : this.active
    let { r, c } = base
    const mg = this.wb.mergeAt(this.m, r, c)
    if (!extend && mg) {
      if (dr > 0) r = mg.r2
      if (dc > 0) c = mg.c2
    }
    const filled = (rr: number, cc: number): boolean => rr < used.rows && cc < used.cols && this.wb.raw(this.m, rr, cc) !== null
    const step = (): void => {
      const nr = Math.min(MAX_ROWS - 1, Math.max(0, r + dr))
      const nc = Math.min(MAX_COLS - 1, Math.max(0, c + dc))
      r = nr
      c = nc
    }
    if (jump) {
      const inb = (rr: number, cc: number): boolean => rr >= 0 && cc >= 0 && rr < MAX_ROWS && cc < MAX_COLS
      const next = (): [number, number] => [r + dr, c + dc]
      let [nr, nc] = next()
      if (!inb(nr, nc)) return
      if (filled(r, c) && filled(nr, nc)) {
        while (inb(nr, nc) && filled(nr, nc)) {
          r = nr
          c = nc
          ;[nr, nc] = next()
        }
      } else {
        r = nr
        c = nc
        while (inb(r + dr, c + dc) && !filled(r, c) && (r < used.rows || dr < 0) && (c < used.cols || dc < 0)) {
          r += dr
          c += dc
        }
        if (!filled(r, c)) {
          if (dr > 0) r = MAX_ROWS - 1
          else if (dr < 0) r = 0
          if (dc > 0) c = MAX_COLS - 1
          else if (dc < 0) c = 0
        }
      }
    } else step()
    // пропускаем скрытые
    while (r > 0 && r < MAX_ROWS - 1 && !this.m.rows.size(r)) r += dr || 1
    while (c > 0 && c < MAX_COLS - 1 && !this.m.cols.size(c)) c += dc || 1
    if (extend) {
      this.select(this.anchor, { r, c }, false, this.active)
      this.ensureVisible(r, c)
    } else {
      this.select({ r, c }, { r, c })
      this.ensureVisible(r, c)
    }
  }

  private currentRegion(): Rect {
    const a = this.active
    const m = this.m
    const has = (r: number, c: number): boolean => r >= 0 && c >= 0 && this.wb.raw(m, r, c) !== null
    if (!has(a.r, a.c) && !has(a.r - 1, a.c) && !has(a.r + 1, a.c) && !has(a.r, a.c - 1) && !has(a.r, a.c + 1)) return { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }
    let rc: Rect = { r1: a.r, c1: a.c, r2: a.r, c2: a.c }
    let grown = true
    const used = this.wb.usedRange(m)
    while (grown) {
      grown = false
      const rowHas = (r: number, c1: number, c2: number): boolean => {
        for (let c = Math.max(0, c1); c <= Math.min(used.cols - 1, c2); c++) if (has(r, c)) return true
        return false
      }
      const colHas = (c: number, r1: number, r2: number): boolean => {
        for (let r = Math.max(0, r1); r <= Math.min(used.rows - 1, r2); r++) if (has(r, c)) return true
        return false
      }
      if (rc.r1 > 0 && rowHas(rc.r1 - 1, rc.c1 - 1, rc.c2 + 1)) (rc.r1--, (grown = true))
      if (rc.r2 < used.rows - 1 && rowHas(rc.r2 + 1, rc.c1 - 1, rc.c2 + 1)) (rc.r2++, (grown = true))
      if (rc.c1 > 0 && colHas(rc.c1 - 1, rc.r1 - 1, rc.r2 + 1)) (rc.c1--, (grown = true))
      if (rc.c2 < used.cols - 1 && colHas(rc.c2 + 1, rc.r1 - 1, rc.r2 + 1)) (rc.c2++, (grown = true))
    }
    return rc
  }

  selectAll(): void {
    const cur = this.range
    const region = this.currentRegion()
    if (rectEq(cur, region) || (region.r2 === MAX_ROWS - 1 && region.c2 === MAX_COLS - 1)) {
      this.selectRect({ r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }, this.active)
    } else this.selectRect(region, { r: region.r1, c: region.c1 })
  }

  // ───────────── мышь ─────────────

  private pos(e: MouseEvent): { x: number; y: number } {
    const b = this.scroller.getBoundingClientRect()
    return { x: e.clientX - b.left, y: e.clientY - b.top }
  }

  private inScrollbar(p: { x: number; y: number }): boolean {
    return p.x >= this.scroller.clientWidth || p.y >= this.scroller.clientHeight
  }

  private hitFilter(p: { x: number; y: number }): { col: number; rect: DOMRect } | null {
    for (const f of this.filterHits) {
      if (p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h) {
        const sb = this.scroller.getBoundingClientRect()
        return { col: f.col, rect: new DOMRect(sb.left + f.x, sb.top + f.y, f.w, f.h) }
      }
    }
    return null
  }

  private resizeHit(p: { x: number; y: number }): { kind: 'col' | 'row'; idx: number } | null {
    if (p.y < HDR_H && p.x > HDR_W) {
      const c = this.colAtX(p.x)
      const scrolling = c >= this.m.freezeC
      const right = this.sxOf(c, scrolling) + this.colW(c)
      if (Math.abs(p.x - right) <= 4) return { kind: 'col', idx: c }
      const left = this.sxOf(c, scrolling)
      if (Math.abs(p.x - left) <= 3 && c > 0) {
        let pc = c - 1
        while (pc > 0 && !this.m.cols.size(pc)) pc--
        return { kind: 'col', idx: pc }
      }
    }
    if (p.x < HDR_W && p.y > HDR_H) {
      const r = this.rowAtY(p.y)
      const scrolling = r >= this.m.freezeR
      const bottom = this.syOf(r, scrolling) + this.rowH(r)
      if (Math.abs(p.y - bottom) <= 3) return { kind: 'row', idx: r }
    }
    return null
  }

  private onHover(e: MouseEvent): void {
    if (this.drag) return
    const p = this.pos(e)
    let cursor = ''
    if (this.inScrollbar(p)) cursor = ''
    else if (this.resizeHit(p)?.kind === 'col') cursor = 'col-resize'
    else if (this.resizeHit(p)?.kind === 'row') cursor = 'row-resize'
    else if (this.fillHandle && Math.abs(p.x - this.fillHandle.x) < 6 && Math.abs(p.y - this.fillHandle.y) < 6) cursor = 'crosshair'
    else if (p.x >= HDR_W && p.y >= HDR_H) cursor = this.hitFilter(p) ? 'pointer' : 'cell'
    this.scroller.style.cursor = cursor
  }

  private onMouseDown(e: MouseEvent): void {
    if (e.button === 2) return
    const p = this.pos(e)
    if (this.inScrollbar(p)) return
    this.lastMouse = p
    // выбор ячейки при вводе формулы
    if (this.edit && this.canPoint() && p.x >= HDR_W && p.y >= HDR_H) {
      e.preventDefault()
      const r = this.rowAtY(p.y)
      const c = this.colAtX(p.x)
      this.setPoint({ r1: r, c1: c, r2: r, c2: c })
      this.drag = { kind: 'point', r, c }
      return
    }
    if (this.edit) this.commitEdit('none')
    this.scroller.focus({ preventScroll: true })
    e.preventDefault()
    const rs = this.resizeHit(p)
    if (rs?.kind === 'col') {
      const sel = this.ranges.some((g) => rs.idx >= g.c1 && rs.idx <= g.c2 && g.r1 === 0 && g.r2 === MAX_ROWS - 1)
      const cols = sel ? this.ranges.flatMap((g) => Array.from({ length: Math.min(200, g.c2 - g.c1 + 1) }, (_, i) => g.c1 + i)) : [rs.idx]
      this.drag = { kind: 'colresize', c: rs.idx, startX: p.x, start: this.m.cols.size(rs.idx), cols }
      return
    }
    if (rs?.kind === 'row') {
      const sel = this.ranges.some((g) => rs.idx >= g.r1 && rs.idx <= g.r2 && g.c1 === 0 && g.c2 === MAX_COLS - 1)
      const rows = sel ? this.ranges.flatMap((g) => Array.from({ length: Math.min(200, g.r2 - g.r1 + 1) }, (_, i) => g.r1 + i)) : [rs.idx]
      this.drag = { kind: 'rowresize', r: rs.idx, startY: p.y, start: this.m.rows.size(rs.idx), rows }
      return
    }
    if (p.x < HDR_W && p.y < HDR_H) {
      this.selectRect({ r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 }, { r: 0, c: 0 })
      return
    }
    if (p.y < HDR_H) {
      const c = this.colAtX(p.x)
      const a = e.shiftKey ? this.anchor.c : c
      this.select({ r: 0, c: a }, { r: MAX_ROWS - 1, c }, e.ctrlKey || e.metaKey, { r: this.active.r > 0 && e.shiftKey ? this.active.r : 0, c: Math.min(a, c) })
      this.drag = { kind: 'col', anchor: a }
      return
    }
    if (p.x < HDR_W) {
      const r = this.rowAtY(p.y)
      const a = e.shiftKey ? this.anchor.r : r
      this.select({ r: a, c: 0 }, { r, c: MAX_COLS - 1 }, e.ctrlKey || e.metaKey, { r: Math.min(a, r), c: 0 })
      this.drag = { kind: 'row', anchor: a }
      return
    }
    const fb = this.hitFilter(p)
    if (fb) {
      this.ev.filter(fb.col, fb.rect)
      return
    }
    if (this.fillHandle && Math.abs(p.x - this.fillHandle.x) < 6 && Math.abs(p.y - this.fillHandle.y) < 6) {
      this.drag = { kind: 'fill', src: { ...this.range }, dest: null }
      this.startAutoScroll()
      return
    }
    const r = this.rowAtY(p.y)
    const c = this.colAtX(p.x)
    if (e.shiftKey) this.select(this.anchor, { r, c }, false, this.active)
    else this.select({ r, c }, { r, c }, e.ctrlKey || e.metaKey)
    this.drag = { kind: 'select' }
    this.startAutoScroll()
  }

  private startAutoScroll(): void {
    clearInterval(this.autoScroll)
    this.autoScroll = window.setInterval(() => {
      if (!this.drag) return
      const p = this.lastMouse
      const sc = this.scroller
      const edge = 24
      let dx = 0
      let dy = 0
      if (p.x > this.vw - edge) dx = Math.min(40, (p.x - this.vw + edge) / 2 + 4)
      else if (p.x < HDR_W + edge && p.x > -200) dx = -Math.min(40, (HDR_W + edge - p.x) / 2 + 4)
      if (p.y > this.vh - edge) dy = Math.min(40, (p.y - this.vh + edge) / 2 + 4)
      else if (p.y < HDR_H + edge && p.y > -200) dy = -Math.min(40, (HDR_H + edge - p.y) / 2 + 4)
      if (dx || dy) {
        sc.scrollLeft += dx
        sc.scrollTop += dy
        this.dragTo(p)
      }
    }, 40)
  }

  private dragTo(p: { x: number; y: number }): void {
    const d = this.drag
    if (!d) return
    const px = Math.max(HDR_W, Math.min(p.x, this.vw - 1))
    const py = Math.max(HDR_H, Math.min(p.y, this.vh - 1))
    if (d.kind === 'select') {
      const r = this.rowAtY(py)
      const c = this.colAtX(px)
      if (r !== this.focusCell.r || c !== this.focusCell.c) {
        const last = this.ranges.length > 1
        const keep = this.ranges.slice(0, -1)
        const rect = this.expandMerges({ r1: this.anchor.r, c1: this.anchor.c, r2: r, c2: c })
        this.ranges = last ? [...keep, rect] : [rect]
        this.focusCell = { r, c }
        this.ev.select()
        this.invalidate()
      }
    } else if (d.kind === 'col') {
      const c = this.colAtX(px)
      const rect = { r1: 0, r2: MAX_ROWS - 1, c1: Math.min(d.anchor, c), c2: Math.max(d.anchor, c) }
      this.ranges = [...this.ranges.slice(0, -1), rect]
      this.ev.select()
      this.invalidate()
    } else if (d.kind === 'row') {
      const r = this.rowAtY(py)
      const rect = { c1: 0, c2: MAX_COLS - 1, r1: Math.min(d.anchor, r), r2: Math.max(d.anchor, r) }
      this.ranges = [...this.ranges.slice(0, -1), rect]
      this.ev.select()
      this.invalidate()
    } else if (d.kind === 'colresize') {
      const w = Math.max(8, d.start + (p.x - d.startX) / this.z)
      for (const c of d.cols) this.m.cols.set(c, Math.round(w))
      this.updateSizer()
      this.invalidate()
    } else if (d.kind === 'rowresize') {
      const hh = Math.max(8, d.start + (p.y - d.startY) / this.z)
      for (const r of d.rows) this.m.rows.set(r, Math.round(hh))
      this.updateSizer()
      this.invalidate()
    } else if (d.kind === 'fill') {
      const r = this.rowAtY(py)
      const c = this.colAtX(px)
      const s = d.src
      const dv = r > s.r2 ? r - s.r2 : r < s.r1 ? s.r1 - r : 0
      const dh = c > s.c2 ? c - s.c2 : c < s.c1 ? s.c1 - c : 0
      let dest: Rect | null = null
      if (dv >= dh && dv > 0) dest = r > s.r2 ? { r1: s.r2 + 1, r2: r, c1: s.c1, c2: s.c2 } : { r1: r, r2: s.r1 - 1, c1: s.c1, c2: s.c2 }
      else if (dh > 0) dest = c > s.c2 ? { c1: s.c2 + 1, c2: c, r1: s.r1, r2: s.r2 } : { c1: c, c2: s.c1 - 1, r1: s.r1, r2: s.r2 }
      d.dest = dest
      this.invalidate()
    } else if (d.kind === 'point') {
      const r = this.rowAtY(py)
      const c = this.colAtX(px)
      this.setPoint({ r1: d.r, c1: d.c, r2: r, c2: c })
    }
  }

  private onWinMove = (e: MouseEvent): void => {
    if (!this.drag) return
    this.lastMouse = this.pos(e)
    this.dragTo(this.lastMouse)
  }

  private onWinUp = (): void => {
    const d = this.drag
    if (!d) return
    this.drag = null
    clearInterval(this.autoScroll)
    if (d.kind === 'colresize') {
      const w = this.m.cols.size(d.c)
      for (const c of d.cols) this.m.cols.set(c, d.start)
      this.wb.setColWidth(this.m, d.cols, w)
      this.updateSizer()
    } else if (d.kind === 'rowresize') {
      const hh = this.m.rows.size(d.r)
      for (const r of d.rows) this.m.rows.set(r, d.start)
      this.wb.setRowHeight(this.m, d.rows, hh)
      this.updateSizer()
    } else if (d.kind === 'fill') {
      if (d.dest) {
        this.wb.fill(this.m, d.src, d.dest)
        const all = { r1: Math.min(d.src.r1, d.dest.r1), c1: Math.min(d.src.c1, d.dest.c1), r2: Math.max(d.src.r2, d.dest.r2), c2: Math.max(d.src.c2, d.dest.c2) }
        this.selectRect(all, { r: d.src.r1, c: d.src.c1 })
      }
      this.invalidate()
    } else if (d.kind === 'point') this.ta.focus()
  }

  private onDblClick(e: MouseEvent): void {
    const p = this.pos(e)
    if (this.inScrollbar(p)) return
    const rs = this.resizeHit(p)
    if (rs?.kind === 'col') {
      this.wb.setColWidth(this.m, [rs.idx], this.fitWidth(rs.idx))
      return
    }
    if (rs?.kind === 'row') {
      this.wb.setRowHeight(this.m, [rs.idx], this.fitHeight(rs.idx))
      return
    }
    if (p.x < HDR_W || p.y < HDR_H) return
    if (this.hitFilter(p)) return
    this.startEdit('edit')
  }

  private onContext(e: MouseEvent): void {
    e.preventDefault()
    const p = this.pos(e)
    if (this.inScrollbar(p)) return
    let target: HeaderTarget = 'cell'
    if (p.x < HDR_W && p.y < HDR_H) target = 'corner'
    else if (p.y < HDR_H) {
      target = 'col'
      const c = this.colAtX(p.x)
      if (!this.ranges.some((g) => c >= g.c1 && c <= g.c2 && g.r1 === 0 && g.r2 === MAX_ROWS - 1)) this.select({ r: 0, c }, { r: MAX_ROWS - 1, c })
    } else if (p.x < HDR_W) {
      target = 'row'
      const r = this.rowAtY(p.y)
      if (!this.ranges.some((g) => r >= g.r1 && r <= g.r2 && g.c1 === 0 && g.c2 === MAX_COLS - 1)) this.select({ r, c: 0 }, { r, c: MAX_COLS - 1 })
    } else {
      const r = this.rowAtY(p.y)
      const c = this.colAtX(p.x)
      if (!this.ranges.some((g) => inRect(g, r, c))) this.select({ r, c }, { r, c })
    }
    this.scroller.focus({ preventScroll: true })
    this.ev.context(e, target)
  }

  // ───────────── редактирование ─────────────

  startEdit(mode: 'enter' | 'edit', initial?: string): void {
    if (this.edit) return
    const { r, c } = this.active
    this.edit = { r, c, mode, pt: null, ptCell: null, ptRect: null }
    this.ta.hidden = false
    this.ta.value = initial ?? this.wb.editText(this.m, r, c)
    this.placeEditor()
    this.ta.focus()
    const end = this.ta.value.length
    this.ta.setSelectionRange(end, end)
    this.ev.editState(true)
    this.ev.editText(this.ta.value)
    this.invalidate()
  }

  /** Ввод из строки формул: показываем то же поле редактирования */
  beginBarEdit(): void {
    if (this.edit) return
    const { r, c } = this.active
    this.edit = { r, c, mode: 'edit', pt: null, ptCell: null, ptRect: null }
    this.ta.hidden = false
    this.ta.value = this.wb.editText(this.m, r, c)
    this.placeEditor()
    this.ev.editState(true)
    this.invalidate()
  }

  setEditText(text: string): void {
    if (!this.edit) return
    this.ta.value = text
    this.edit.pt = null
    this.edit.ptCell = null
    this.edit.ptRect = null
    this.placeEditor()
    this.invalidate()
  }

  private placeEditor(): void {
    if (!this.edit) return
    const { r, c } = this.edit
    const b = this.cellScreenRect(r, c)
    const st = this.wb.styleAt(this.m, r, c)
    const ta = this.ta
    const font = this.fontOf(st)
    ta.style.font = font
    ta.style.color = st.color ?? this.colors.text
    ta.style.background = st.bg ?? this.colors.cell
    ta.style.textAlign = st.ha ?? (typeof this.wb.value(this.m, r, c) === 'number' ? 'right' : 'left')
    ta.style.left = `${b.x}px`
    ta.style.top = `${b.y}px`
    ta.style.width = `${Math.max(b.w, 24)}px`
    ta.style.height = `${Math.max(b.h, 20)}px`
    const needW = Math.min(this.vw - b.x - 4, Math.max(b.w, this.textWidth(ta.value, font) + 14 * this.z))
    ta.style.width = `${Math.max(b.w, needW)}px`
    ta.style.height = '0px'
    ta.style.height = `${Math.max(b.h, Math.min(this.vh - b.y - 4, ta.scrollHeight + 2))}px`
    this.placeSuggestions()
  }

  private textWidth(text: string, font: string): number {
    let w = 0
    for (const ln of text.split('\n')) w = Math.max(w, this.measure(font, ln))
    return w
  }

  private onEditInput(): void {
    if (!this.edit) return
    this.edit.pt = null
    this.edit.ptCell = null
    this.edit.ptRect = null
    if (this.edit.mode === 'enter' && this.ta.value.length === 0) this.edit.mode = 'enter'
    this.ev.editText(this.ta.value)
    this.placeEditor()
    this.updateSuggestions()
    this.invalidate()
  }

  /** Можно ли сейчас вставить ссылку на ячейку по клику */
  private canPoint(): boolean {
    const e = this.edit
    if (!e) return false
    const v = this.ta.value
    if (!v.startsWith('=')) return false
    if (e.pt) return true
    const pos = this.ta.selectionStart
    if (pos !== this.ta.selectionEnd) return false
    const before = v.slice(0, pos).replace(/\s+$/, '')
    return before.length > 0 && /[=+\-*/^&(,;<>:%]$/.test(before)
  }

  private setPoint(rect: Rect): void {
    const e = this.edit
    if (!e) return
    const rc = this.expandMerges(rect)
    const single = rc.r1 === rc.r2 && rc.c1 === rc.c2
    const text = single ? addr(rc.r1, rc.c1) : rangeStr(rc)
    const v = this.ta.value
    const start = e.pt?.start ?? this.ta.selectionStart
    const end = e.pt?.end ?? this.ta.selectionEnd
    const sheetPrefix = ''
    this.ta.value = v.slice(0, start) + sheetPrefix + text + v.slice(end)
    e.pt = { start, end: start + sheetPrefix.length + text.length }
    e.ptCell = { r: rc.r2 === rect.r2 ? rect.r2 : rc.r2, c: rect.c2 }
    e.ptRect = rc
    this.ta.setSelectionRange(e.pt.end, e.pt.end)
    this.ev.editText(this.ta.value)
    this.placeEditor()
    this.ensureVisible(rect.r2, rect.c2)
    this.invalidate()
  }

  commitEdit(move: 'down' | 'up' | 'right' | 'left' | 'none'): void {
    const e = this.edit
    if (!e) return
    const text = this.ta.value
    this.edit = null
    this.ta.hidden = true
    this.hideSuggestions()
    this.ev.editState(false)
    const raw = this.wb.editText(this.m, e.r, e.c)
    if (text !== raw) {
      this.wb.setInput(this.m, e.r, e.c, text)
      const st = this.wb.styleAt(this.m, e.r, e.c)
      if (st.wrap) {
        const need = this.fitHeight(e.r)
        if (need > this.m.rows.size(e.r)) this.wb.setRowHeight(this.m, [e.r], need)
      }
    }
    this.copyRect = null
    this.focus()
    this.invalidate()
    if (move !== 'none') this.step(move, { r: e.r, c: e.c })
    else this.ev.select()
  }

  // Tab → Tab → Enter возвращает в столбец, с которого начался ввод по строке (как в Excel)
  private step(move: 'down' | 'up' | 'right' | 'left', from: { r: number; c: number }): void {
    const prev = this.tabAnchor && this.tabAnchor.r === from.r && this.tabAnchor.c === from.c ? this.tabAnchor : null
    const single = this.ranges.length === 1 && this.range.r1 === this.range.r2 && this.range.c1 === this.range.c2
    this.moveInSelection(move === 'down' ? 1 : move === 'up' ? -1 : 0, move === 'right' ? 1 : move === 'left' ? -1 : 0)
    if (single && (move === 'right' || move === 'left')) this.tabAnchor = { r: this.active.r, c: this.active.c, startCol: prev ? prev.startCol : from.c }
    else {
      if (single && move === 'down' && prev && this.active.c !== prev.startCol) {
        const cell = { r: this.active.r, c: prev.startCol }
        this.select(cell, cell)
      }
      this.tabAnchor = null
    }
  }

  cancelEdit(): void {
    if (!this.edit) return
    this.edit = null
    this.ta.hidden = true
    this.hideSuggestions()
    this.ev.editState(false)
    this.ev.select()
    this.focus()
    this.invalidate()
  }

  private onEditKey(e: KeyboardEvent): void {
    const ed = this.edit
    if (!ed) return
    const mod = e.ctrlKey || e.metaKey
    if (this.sug.hidden === false && this.sugItems.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        this.sugIdx = (this.sugIdx + (e.key === 'ArrowDown' ? 1 : -1) + this.sugItems.length) % this.sugItems.length
        this.renderSuggestions()
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        this.acceptSuggestion(this.sugIdx)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.hideSuggestions()
        return
      }
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.altKey) {
        const p = this.ta.selectionStart
        this.ta.setRangeText('\n', p, this.ta.selectionEnd, 'end')
        this.onEditInput()
      } else this.commitEdit(e.shiftKey ? 'up' : 'down')
    } else if (e.key === 'Tab') {
      e.preventDefault()
      this.commitEdit(e.shiftKey ? 'left' : 'right')
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      this.cancelEdit()
    } else if (e.key === 'F2') {
      e.preventDefault()
      ed.mode = ed.mode === 'enter' ? 'edit' : 'enter'
    } else if (!mod && !e.altKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      const isFormula = this.ta.value.startsWith('=')
      const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown'
      if (ed.mode === 'enter' && !e.shiftKey) {
        if (isFormula && (this.canPoint() || ed.ptCell)) {
          e.preventDefault()
          const cur = ed.ptCell ?? { r: this.active.r, c: this.active.c }
          const nr = Math.max(0, cur.r + (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0))
          const nc = Math.max(0, cur.c + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0))
          this.setPoint({ r1: nr, c1: nc, r2: nr, c2: nc })
          ed.ptCell = { r: nr, c: nc }
        } else {
          e.preventDefault()
          this.commitEdit(e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowRight' ? 'right' : 'left')
        }
      } else if (vertical && ed.mode === 'enter') {
        e.preventDefault()
      }
    } else if (mod && !e.shiftKey && e.code === 'KeyA') {
      // выделить весь текст ячейки
    } else if (mod || e.key.startsWith('F')) {
      if (this.ev.shortcut(e)) e.preventDefault()
    }
    if (e.key.length === 1 && !mod && ed.mode === 'enter') ed.mode = 'enter'
  }

  // ───────────── автодополнение функций ─────────────

  private token(): { text: string; start: number } | null {
    const v = this.ta.value
    if (!v.startsWith('=')) return null
    const pos = this.ta.selectionStart
    const m = /([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_.]*)$/.exec(v.slice(0, pos))
    if (!m) return null
    const before = v.slice(0, pos - m[1].length).replace(/\s+$/, '')
    if (!before || !/[=+\-*/^&(,;<>:%]$/.test(before)) return null
    if (/^[A-Za-z]{1,3}\d*$/.test(m[1]) && /\d/.test(m[1])) return null
    return { text: m[1], start: pos - m[1].length }
  }

  private updateSuggestions(): void {
    const tk = this.token()
    if (!tk) return this.hideSuggestions()
    const q = tk.text.toUpperCase()
    const list = this.ev
      .functions()
      .filter((f) => f.startsWith(q) && f !== q)
      .slice(0, 8)
    if (!list.length) return this.hideSuggestions()
    this.sugItems = list
    this.sugIdx = 0
    this.renderSuggestions()
  }

  private renderSuggestions(): void {
    this.sug.replaceChildren(
      ...this.sugItems.map((f, i) =>
        h(
          'div',
          {
            class: `xl-sug-item ${i === this.sugIdx ? 'on' : ''}`,
            onmousedown: (e: Event) => {
              e.preventDefault()
              this.acceptSuggestion(i)
            }
          },
          f
        )
      )
    )
    this.sug.hidden = false
    this.placeSuggestions()
  }

  private placeSuggestions(): void {
    if (this.sug.hidden) return
    const b = this.ta.getBoundingClientRect()
    const r = this.root.getBoundingClientRect()
    this.sug.style.left = `${b.left - r.left}px`
    this.sug.style.top = `${b.bottom - r.top + 2}px`
  }

  private hideSuggestions(): void {
    this.sug.hidden = true
    this.sugItems = []
  }

  private acceptSuggestion(i: number): void {
    const tk = this.token()
    const name = this.sugItems[i]
    if (!tk || !name) return
    const pos = this.ta.selectionStart
    this.ta.setRangeText(`${name}(`, tk.start, pos, 'end')
    this.hideSuggestions()
    this.onEditInput()
  }

  // ───────────── клавиатура ─────────────

  private moveInSelection(dr: number, dc: number): void {
    const g = this.range
    const multi = g.r1 !== g.r2 || g.c1 !== g.c2
    if (!multi || this.ranges.length > 1) {
      this.moveBy(dr, dc, false, false)
      return
    }
    // внутри выделенного диапазона: по строке/столбцу с переносом
    let { r, c } = this.active
    if (dr) {
      r += dr
      if (r > g.r2) {
        r = g.r1
        c = c + 1 > g.c2 ? g.c1 : c + 1
      } else if (r < g.r1) {
        r = g.r2
        c = c - 1 < g.c1 ? g.c2 : c - 1
      }
    } else if (dc) {
      c += dc
      if (c > g.c2) {
        c = g.c1
        r = r + 1 > g.r2 ? g.r1 : r + 1
      } else if (c < g.c1) {
        c = g.c2
        r = r - 1 < g.r1 ? g.r2 : r - 1
      }
    }
    this.active = { r, c }
    this.ensureVisible(r, c)
    this.ev.select()
    this.invalidate()
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (this.edit) return
    const mod = e.ctrlKey || e.metaKey
    const k = e.key
    if (k === 'Tab' && !mod) {
      e.preventDefault()
      this.step(e.shiftKey ? 'left' : 'right', { ...this.active })
      return
    }
    if (k === 'Enter') {
      e.preventDefault()
      if (e.altKey) return
      this.step(e.shiftKey ? 'up' : 'down', { ...this.active })
      return
    }
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
    if (arrows[k] && !e.altKey) {
      e.preventDefault()
      this.moveBy(arrows[k][0], arrows[k][1], e.shiftKey, mod)
      return
    }
    const page = Math.max(1, Math.floor((this.vh - HDR_H) / (DEFAULT_ROW_H * this.z)) - 1)
    if (k === 'PageDown' || k === 'PageUp') {
      if (mod) return
      e.preventDefault()
      const d = k === 'PageDown' ? page : -page
      const r = Math.max(0, Math.min(MAX_ROWS - 1, (e.shiftKey ? this.focusCell.r : this.active.r) + d))
      if (e.shiftKey) this.select(this.anchor, { r, c: this.focusCell.c }, false, this.active)
      else this.select({ r, c: this.active.c }, { r, c: this.active.c })
      this.ensureVisible(r, this.active.c)
      return
    }
    if (k === 'Home') {
      e.preventDefault()
      const r = mod ? 0 : this.active.r
      if (e.shiftKey) this.select(this.anchor, { r, c: 0 }, false, this.active)
      else this.select({ r, c: 0 }, { r, c: 0 })
      this.ensureVisible(r, 0)
      this.scroller.scrollLeft = 0
      if (mod) this.scroller.scrollTop = 0
      return
    }
    if (k === 'End') {
      if (!mod) return
      e.preventDefault()
      const u = this.wb.usedRange(this.m)
      const r = Math.max(0, u.rows - 1)
      const c = Math.max(0, u.cols - 1)
      if (e.shiftKey) this.select(this.anchor, { r, c }, false, this.active)
      else this.select({ r, c }, { r, c })
      this.ensureVisible(r, c)
      return
    }
    if (k === 'Escape') {
      if (this.copyRect) {
        this.copyRect = null
        this.invalidate()
      }
      return
    }
    if (e.code === 'Space' && (mod || e.shiftKey) && !e.altKey) {
      e.preventDefault()
      if (mod) this.select({ r: 0, c: this.active.c }, { r: MAX_ROWS - 1, c: this.range.c2 }, false, this.active)
      else this.select({ r: this.active.r, c: 0 }, { r: this.range.r2, c: MAX_COLS - 1 }, false, this.active)
      return
    }
    if (mod && !e.shiftKey && e.code === 'KeyA') {
      e.preventDefault()
      this.selectAll()
      return
    }
    if (mod && !e.shiftKey && e.code === 'KeyC') {
      e.preventDefault()
      void this.copy(false)
      return
    }
    if (mod && !e.shiftKey && e.code === 'KeyX') {
      e.preventDefault()
      void this.copy(true)
      return
    }
    if (mod && !e.shiftKey && e.code === 'KeyV') {
      e.preventDefault()
      void this.paste('all')
      return
    }
    if (mod && e.code === 'KeyD') {
      e.preventDefault()
      this.fillSelection('down')
      return
    }
    if (mod && e.code === 'KeyR') {
      e.preventDefault()
      this.fillSelection('right')
      return
    }
    if (k === 'F2') {
      e.preventDefault()
      this.startEdit('edit')
      return
    }
    if (k === 'Delete' || k === 'Backspace') {
      e.preventDefault()
      this.wb.clear(this.m, this.ranges, 'contents')
      return
    }
    if (mod || k.startsWith('F')) {
      if (this.ev.shortcut(e)) e.preventDefault()
      return
    }
    if (k.length === 1 && !e.altKey) {
      e.preventDefault()
      this.startEdit('enter', k)
      this.updateSuggestions()
      return
    }
    if (k === 'Process' || k === 'Unidentified') this.startEdit('enter', '')
  }

  // ───────────── буфер обмена ─────────────

  private htmlOf(rect: Rect): string {
    const rows: string[] = []
    for (let r = rect.r1; r <= rect.r2; r++) {
      const cells: string[] = []
      for (let c = rect.c1; c <= rect.c2; c++) {
        const st = this.wb.styleAt(this.m, r, c)
        const d = this.wb.display(this.m, r, c)
        const css = [st.b ? 'font-weight:bold' : '', st.i ? 'font-style:italic' : '', st.u ? 'text-decoration:underline' : '', st.color ? `color:${st.color}` : '', st.bg ? `background:${st.bg}` : '', st.ha ? `text-align:${st.ha}` : '']
          .filter(Boolean)
          .join(';')
        cells.push(`<td${css ? ` style="${css}"` : ''}>${esc(d.t).replace(/\n/g, '<br>')}</td>`)
      }
      rows.push(`<tr>${cells.join('')}</tr>`)
    }
    return `<table border="1" cellspacing="0" cellpadding="3">${rows.join('')}</table>`
  }

  async copy(cut: boolean): Promise<void> {
    if (this.ranges.length > 1) {
      this.ev.notify('multi')
      return
    }
    const rect = this.range
    const used = this.wb.usedRange(this.m)
    const eff: Rect = { ...rect, r2: Math.min(rect.r2, Math.max(rect.r1, used.rows - 1)), c2: Math.min(rect.c2, Math.max(rect.c1, used.cols - 1)) }
    const clip = this.wb.copyCells(this.m, eff)
    const tsv = this.wb.tsv(this.m, eff)
    internalClip = { clip, tsv, cut: cut ? { m: this.m, rect: eff } : null }
    this.copyRect = rect
    this.invalidate()
    try {
      await window.api.writeClipboard({ text: tsv, html: this.htmlOf(eff) })
    } catch {
      await navigator.clipboard?.writeText(tsv).catch(() => undefined)
    }
  }

  async paste(what: 'all' | 'values' | 'formats' | 'transpose'): Promise<void> {
    let text = ''
    try {
      text = (await window.api.readClipboard()).text
    } catch {
      text = (await navigator.clipboard?.readText().catch(() => '')) ?? ''
    }
    const norm = (s: string): string => s.replace(/\r\n?/g, '\n').replace(/\n$/, '')
    const target = this.range
    const r0 = target.r1
    const c0 = target.c1
    const ic = internalClip
    if (ic && norm(ic.tsv) === norm(text)) {
      const h1 = ic.clip.cells.length
      const w1 = ic.clip.cells[0]?.length ?? 0
      if (what === 'transpose') {
        this.wb.tx('Вставка', this.m, () => {
          for (let i = 0; i < h1; i++) {
            for (let j = 0; j < w1; j++) {
              const cell = ic.clip.cells[i][j]
              this.wb.setRaw(this.m, r0 + j, c0 + i, cell.f ? (cell.raw as string) : cell.raw, cell.f)
              this.wb.setStyleId(this.m, r0 + j, c0 + i, cell.sid)
            }
          }
        })
        this.selectRect({ r1: r0, c1: c0, r2: r0 + w1 - 1, c2: c0 + h1 - 1 }, { r: r0, c: c0 })
        return
      }
      const rw = target.r2 - target.r1 + 1
      const cw = target.c2 - target.c1 + 1
      let result: Rect
      if (h1 === 1 && w1 === 1 && (rw > 1 || cw > 1)) {
        result = target
        this.wb.tx('Вставка', this.m, () => {
          for (const g of this.ranges) for (let r = g.r1; r <= Math.min(g.r2, g.r1 + 5000); r++) for (let c = g.c1; c <= Math.min(g.c2, g.c1 + 200); c++) this.wb.pasteCells(this.m, ic.clip, r, c, what)
        })
      } else result = this.wb.pasteCells(this.m, ic.clip, r0, c0, what)
      if (ic.cut && what === 'all') {
        const cutSrc = ic.cut
        internalClip = null
        this.wb.clear(cutSrc.m, [cutSrc.rect], 'all')
        // повторно записываем вставленное: очистка могла затронуть пересечение
        if (rectsOverlap(cutSrc.rect, result)) this.wb.pasteCells(this.m, ic.clip, r0, c0, 'all')
      }
      this.copyRect = null
      this.selectRect(result, { r: r0, c: c0 })
      return
    }
    if (!text) return
    const rect = this.wb.pasteText(this.m, text, r0, c0)
    this.copyRect = null
    this.selectRect(rect, { r: r0, c: c0 })
  }

  fillSelection(dir: 'down' | 'right'): void {
    const g = this.range
    if (dir === 'down' && g.r2 > g.r1) this.wb.fill(this.m, { ...g, r2: g.r1 }, { ...g, r1: g.r1 + 1 })
    else if (dir === 'right' && g.c2 > g.c1) this.wb.fill(this.m, { ...g, c2: g.c1 }, { ...g, c1: g.c1 + 1 })
  }

  /** Подгоняет высоты строк с переносом под текст */
  fitWrappedRows(rows: number[]): void {
    for (const r of rows) {
      const need = this.fitHeight(r)
      if (need > this.m.rows.size(r)) this.wb.setRowHeight(this.m, [r], need)
    }
  }
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2
}

export { DEFAULT_COL_W }
