import { HyperFormula } from 'hyperformula'
import ruRU from 'hyperformula/es/i18n/languages/ruRU'
import type { FileFilter } from '../../../shared/types'
import type { Editor, EditorHost, LoadContext } from '../../core/editor'
import { h, baseName, extOf, stripExt, uid } from '../../core/dom'
import { icon } from '../../core/icons'
import { t, bind, getLang, onLangChange } from '../../core/i18n'
import { tip } from '../../core/tip'
import { contextMenu, toast, confirmDialog, type MenuItem } from '../../core/modal'
import { popover } from '../../core/popover'
import '../../styles/excel.css'
import '../../locales/excel'
import { Workbook, type CfRule, type ChartDef, type SheetMeta } from './engine'
import { Grid, type HeaderTarget } from './grid'
import { XRibbon } from './ribbon'
import { ChartLayer } from './charts'
import { decodeTableText, exportCsv, exportXlsx, importCsv, importXls, importXlsx } from './xlsx'
import { applyFilter, clearFilters, dataRegion, filterPopup, toggleFilter } from './filter'
import { askNumber, askText, chartDialog, cfDialog, colLabel, functionDialog, sortDialog } from './dialogs'
import { buildPrintHtml } from './print'
import { MAX_COLS, MAX_ROWS, addr, colName, parseAddr, parseRange, rangeStr, type Border, type Rect, type Style } from './model'
import { palette } from './ui'

interface ViewState {
  sx: number
  sy: number
  ranges: Rect[]
  active: { r: number; c: number }
  z: number
}

const thin: Border = { s: 'thin', c: '#000000' }
const medium: Border = { s: 'medium', c: '#000000' }
const thick: Border = { s: 'thick', c: '#000000' }
const double: Border = { s: 'double', c: '#000000' }

const locale = (): string => (getLang() === 'ru' ? 'ru-RU' : 'en-US')

let fnNames: { en: string[]; ru: string[] } | null = null
function functionNames(): { en: string[]; ru: string[] } {
  if (!fnNames) {
    const en = HyperFormula.getRegisteredFunctionNames('enGB').slice().sort()
    const ru = Object.values((ruRU as unknown as { functions: Record<string, string> }).functions).sort()
    fnNames = { en, ru }
  }
  return fnNames
}

export class ExcelEditor implements Editor {
  readonly kind = 'excel' as const
  readonly defaultExt = 'xlsx'
  readonly root = h('div', { class: 'excel-editor' })
  wb!: Workbook
  grid!: Grid
  m!: SheetMeta
  charts!: ChartLayer

  private host!: EditorHost
  private path: string | null = null
  private ribbon!: XRibbon
  private notice = h('div', { class: 'w-notice', hidden: true })
  private findBar!: HTMLElement
  private findInput!: HTMLInputElement
  private replaceInput!: HTMLInputElement
  private replaceRow!: HTMLElement
  private findCount!: HTMLElement
  private findCase = false
  private findWhole = false
  private nameBox!: HTMLInputElement
  private formulaInput!: HTMLInputElement
  private gridWrap = h('div', { class: 'xl-gridwrap' })
  private sheetsEl = h('div', { class: 'xl-sheets' })
  private statusStats = h('span', { class: 'xl-stats' })
  private zoomRange!: HTMLInputElement
  private zoomVal!: HTMLElement
  private views = new WeakMap<SheetMeta, ViewState>()
  private sheetKey = ''
  private loading = true
  private offLang?: () => void
  private offChange?: () => void
  private statsTimer = 0

  saveFilters(): FileFilter[] {
    return [
      { name: 'Excel', extensions: ['xlsx'] },
      { name: 'CSV', extensions: ['csv'] }
    ]
  }

  // ───────────── построение интерфейса ─────────────

  init(host: EditorHost): void {
    this.host = host
    this.ribbon = new XRibbon(this, host)
    this.findBar = this.buildFind()
    this.root.append(this.ribbon.el, this.notice, this.findBar, this.buildFormulaBar(), this.gridWrap, this.buildBottom())
    this.offLang = onLangChange(() => {
      this.sheetKey = ''
      this.renderSheets()
      this.ribbon.update()
      this.updateStats()
    })
  }

  private buildFormulaBar(): HTMLElement {
    this.nameBox = h('input', { class: 'xl-name', type: 'text', spellcheck: false }) as HTMLInputElement
    tip(this.nameBox, 'xl.nameBox', 'xl.nameBoxDesc')
    this.nameBox.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        this.goTo(this.nameBox.value)
      } else if (e.key === 'Escape') {
        this.updateSelectionUi()
        this.grid.focus()
      }
    })
    this.nameBox.addEventListener('focus', () => this.nameBox.select())
    const fx = h('button', { class: 'xl-fx', html: '<i>fx</i>', onclick: () => void this.insertFunction() })
    tip(fx, 'xl.fn.insert', 'xl.fn.insertDesc')
    this.formulaInput = h('input', { class: 'xl-fbar', type: 'text', spellcheck: false }) as HTMLInputElement
    tip(this.formulaInput, 'xl.formulaBar', 'xl.formulaBarDesc')
    this.formulaInput.addEventListener('focus', () => {
      if (!this.grid.editing) this.grid.beginBarEdit()
    })
    this.formulaInput.addEventListener('input', () => this.grid.setEditText(this.formulaInput.value))
    this.formulaInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        this.grid.commitEdit('down')
      } else if (e.key === 'Escape') {
        e.preventDefault()
        this.grid.cancelEdit()
      }
    })
    return h('div', { class: 'xl-formula' }, this.nameBox, fx, this.formulaInput)
  }

  private buildBottom(): HTMLElement {
    const add = h('button', { class: 'xl-sheet-add', html: icon('plus', 16), onclick: () => this.addSheet() })
    tip(add, 'xl.insert.sheet', 'xl.insert.sheetDesc')
    this.zoomRange = h('input', { type: 'range', min: '40', max: '300', step: '10', value: '100' }) as HTMLInputElement
    this.zoomVal = h('span', { class: 'zoom-val' }, '100%')
    this.zoomRange.addEventListener('input', () => this.grid.setZoom(parseInt(this.zoomRange.value, 10) / 100))
    const zo = h('button', { class: 'icon-btn small', html: icon('zoomOut', 15), onclick: () => this.grid.setZoom(this.grid.z - 0.1) })
    const zi = h('button', { class: 'icon-btn small', html: icon('zoomIn', 15), onclick: () => this.grid.setZoom(this.grid.z + 0.1) })
    tip(zo, 'xl.zoomOut')
    tip(zi, 'xl.zoomIn')
    return h('div', { class: 'xl-bottom' }, add, this.sheetsEl, h('div', { class: 'grow' }), this.statusStats, zo, this.zoomRange, zi, this.zoomVal)
  }

  private buildFind(): HTMLElement {
    this.findInput = h('input', { class: 'input find', type: 'text' }) as HTMLInputElement
    bind(this.findInput, 'xl.find.placeholder', 'placeholder')
    this.replaceInput = h('input', { class: 'input repl', type: 'text' }) as HTMLInputElement
    bind(this.replaceInput, 'xl.find.replacePlaceholder', 'placeholder')
    this.findCount = h('span', { class: 'count' })
    const toggle = (key: string, text: string, on: (b: HTMLButtonElement) => void): HTMLButtonElement => {
      const b = h('button', { class: 'tb-btn' }, text)
      b.addEventListener('click', () => on(b))
      tip(b, key)
      return b
    }
    const caseBtn = toggle('xl.find.case', 'Aa', (b) => {
      this.findCase = !this.findCase
      b.classList.toggle('on', this.findCase)
      this.updateFindCount()
    })
    const wholeBtn = toggle('xl.find.whole', 'ab|', (b) => {
      this.findWhole = !this.findWhole
      b.classList.toggle('on', this.findWhole)
      this.updateFindCount()
    })
    const prev = h('button', { class: 'icon-btn small', html: icon('up', 16), onclick: () => this.findNext(-1) })
    const next = h('button', { class: 'icon-btn small', html: icon('down', 16), onclick: () => this.findNext(1) })
    tip(prev, 'xl.find.prev', undefined, 'Shift+Enter')
    tip(next, 'xl.find.next', undefined, 'Enter')
    const close = h('button', { class: 'icon-btn small', html: icon('x', 16), onclick: () => this.closeFind() })
    tip(close, 'common.close', undefined, 'Esc')
    const replace = bind(h('button', { class: 'btn', onclick: () => this.replaceCurrent() }), 'xl.find.replace')
    const replaceAll = bind(h('button', { class: 'btn', onclick: () => this.replaceAll() }), 'xl.find.replaceAll')
    this.replaceRow = h('div', { style: 'display:flex;gap:6px;align-items:center', hidden: true }, this.replaceInput, replace, replaceAll)
    this.findInput.addEventListener('input', () => this.updateFindCount())
    const keys = (e: KeyboardEvent, enter: () => void): void => {
      if (e.key === 'Enter') {
        e.preventDefault()
        enter()
      } else if (e.key === 'Escape') this.closeFind()
    }
    this.findInput.addEventListener('keydown', (e) => keys(e, () => this.findNext(e.shiftKey ? -1 : 1)))
    this.replaceInput.addEventListener('keydown', (e) => keys(e, () => this.replaceCurrent()))
    return h('div', { class: 'w-find', hidden: true }, this.findInput, prev, next, this.findCount, caseBtn, wholeBtn, this.replaceRow, h('div', { class: 'tb-spacer' }), close)
  }

  // ───────────── загрузка / сохранение ─────────────

  async load(data: Uint8Array | null, ctx: LoadContext): Promise<void> {
    this.path = ctx.path
    this.loading = true
    let wb: Workbook
    let warnings: string[] = []
    const ext = ctx.path ? extOf(ctx.path) : ''
    const isZip = !!data && data.length > 3 && data[0] === 0x50 && data[1] === 0x4b
    if (!data || (!data.length && ext !== 'xls')) wb = new Workbook(locale())
    else if (ext !== 'xls' && !isZip && (ext === 'csv' || ext === 'tsv' || ext === 'txt' || !ctx.fromRecovery)) wb = importCsv(decodeTableText(data), locale())
    else {
      // Recovery snapshots are XLSX even when the source is a legacy workbook.
      const importer = ext === 'xls' && !isZip && !ctx.fromRecovery ? importXls : importXlsx
      const res = await importer(data, locale())
      wb = res.wb
      warnings = res.warnings
    }
    this.mount(wb)
    this.showWarnings(warnings, ext === 'xls')
    this.loading = false
  }

  private mount(wb: Workbook): void {
    this.offChange?.()
    this.charts?.destroy()
    this.grid?.destroy()
    this.gridWrap.replaceChildren()
    this.wb = wb
    this.m = wb.sheets[0]
    this.grid = new Grid(wb, {
      select: () => {
        this.charts?.select(null)
        this.onSelect()
      },
      editText: (text) => {
        if (this.formulaInput.value !== text) this.formulaInput.value = text
      },
      editState: (on) => {
        this.root.classList.toggle('editing', on)
        if (!on) {
          this.updateSelectionUi()
          if (document.activeElement === this.formulaInput) this.formulaInput.blur()
        }
      },
      context: (e, target) => this.showContext(e, target),
      filter: (col, rect) => filterPopup(rect, this.wb, this.m, col, (asc) => this.sortByColumn(col, asc)),
      zoom: (z) => {
        this.zoomRange.value = String(Math.round(z * 100))
        this.zoomVal.textContent = `${Math.round(z * 100)}%`
        this.charts.place()
      },
      scrolled: () => this.charts.place(),
      shortcut: (e) => this.shortcut(e),
      functions: () => {
        const f = functionNames()
        return getLang() === 'ru' ? [...f.ru, ...f.en] : f.en
      },
      notify: (k) => k === 'multi' && toast(t('xl.multiCopy'), 'info')
    })
    this.charts = new ChartLayer(wb, this.grid, {
      edit: (def) => void this.editChart(def),
      removed: () => this.grid.focus()
    })
    this.grid.root.append(this.charts.el)
    this.gridWrap.append(this.grid.root)
    this.grid.setSheet(this.m)
    this.charts.setSheet(this.m)
    this.sheetKey = ''
    this.renderSheets()
    this.offChange = wb.onChange(() => this.onWorkbookChange())
    this.onSelect()
    requestAnimationFrame(() => this.grid.invalidate())
  }

  private showWarnings(keys: string[], legacy: boolean): void {
    if (!keys.length && !legacy) {
      this.notice.hidden = true
      return
    }
    const names = keys.map((k) => t(`xl.warn.${k}`)).join(', ')
    const message = [legacy && t('xl.xlsImport'), names && t('xl.warn.text', { items: names })].filter(Boolean).join(' ')
    this.notice.replaceChildren(h('span', { html: icon('alert', 16), style: 'display:flex;color:var(--k-pdf)' }), h('span', { class: 'grow' }, message), h('button', { class: 'btn', onclick: () => (this.notice.hidden = true) }, t('common.ok')))
    this.notice.hidden = false
  }

  prepareSave(): void {
    this.grid?.commitEdit('none')
  }

  async serialize(path?: string | null): Promise<Uint8Array | string> {
    const ext = path ? extOf(path) : ''
    if (ext === 'xls') throw new Error(t('xl.xlsReadOnly'))
    if (ext === 'csv' || ext === 'tsv') return exportCsv(this.wb, this.m)
    return exportXlsx(this.wb)
  }

  private onWorkbookChange(): void {
    if (!this.loading) this.host.markDirty()
    if (!this.wb.sheets.includes(this.m)) {
      this.switchSheet(this.wb.sheets[0])
    }
    this.renderSheets()
    this.ribbon.update()
    this.updateSelectionUi()
    this.queueStats()
  }

  // ───────────── листы ─────────────

  private renderSheets(): void {
    const key = this.wb.sheets.map((s) => `${s.name}|${s.tabColor ?? ''}`).join('\n') + `#${this.wb.sheets.indexOf(this.m)}`
    if (key === this.sheetKey) return
    this.sheetKey = key
    this.sheetsEl.replaceChildren(
      ...this.wb.sheets.map((s) => {
        const b = h(
          'button',
          {
            class: `xl-sheet ${s === this.m ? 'on' : ''}`,
            style: s.tabColor ? `--tab:${s.tabColor}` : '',
            onclick: () => this.switchSheet(s),
            ondblclick: () => void this.renameSheet(s),
            oncontextmenu: (e: MouseEvent) => {
              e.preventDefault()
              this.sheetMenu(e, s)
            }
          },
          s.name
        )
        return b
      })
    )
    this.sheetsEl.querySelector('.xl-sheet.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  switchSheet(s: SheetMeta): void {
    if (s === this.m && this.grid.m === s) return
    this.views.set(this.m, this.grid.viewState())
    this.m = s
    this.grid.setSheet(s, this.views.get(s))
    this.charts.setSheet(s)
    this.zoomRange.value = String(Math.round(this.grid.z * 100))
    this.zoomVal.textContent = `${Math.round(this.grid.z * 100)}%`
    this.sheetKey = ''
    this.renderSheets()
    this.ribbon.update()
    this.grid.focus()
  }

  addSheet(): void {
    const s = this.wb.addSheet()
    this.switchSheet(s)
  }

  private async renameSheet(s: SheetMeta): Promise<void> {
    const name = await askText(t('xl.sheet.rename'), t('xl.sheet.name'), s.name)
    if (name === null) return
    if (!this.wb.renameSheet(s, name)) toast(t('xl.sheet.nameBusy'), 'error')
  }

  async deleteSheet(s: SheetMeta = this.m): Promise<void> {
    if (this.wb.sheets.length <= 1) {
      toast(t('xl.sheet.lastOne'), 'error')
      return
    }
    if (!(await confirmDialog({ title: t('xl.sheet.deleteTitle'), message: t('xl.sheet.deleteMsg', { name: s.name }), confirm: t('xl.delete'), danger: true }))) return
    const idx = this.wb.sheets.indexOf(s)
    this.wb.removeSheet(s)
    if (!this.wb.sheets.includes(this.m)) this.switchSheet(this.wb.sheets[Math.max(0, idx - 1)])
  }

  private sheetMenu(e: MouseEvent, s: SheetMeta): void {
    const idx = this.wb.sheets.indexOf(s)
    contextMenu(e.clientX, e.clientY, [
      { label: t('xl.sheet.rename'), action: () => void this.renameSheet(s) },
      { label: t('xl.sheet.duplicate'), action: () => this.switchSheet(this.wb.duplicateSheet(s)) },
      { label: t('xl.sheet.color'), action: () => palette(e.target as HTMLElement, { noneLabel: t('xl.noColor') }, (c) => this.wb.tx('tab', s, () => (s.tabColor = c ?? undefined))) },
      { separator: true },
      { label: t('xl.sheet.moveLeft'), disabled: idx === 0, action: () => this.wb.moveSheet(s, idx - 1) },
      { label: t('xl.sheet.moveRight'), disabled: idx === this.wb.sheets.length - 1, action: () => this.wb.moveSheet(s, idx + 1) },
      { separator: true },
      { label: t('xl.delete'), danger: true, action: () => void this.deleteSheet(s) }
    ])
  }

  // ───────────── выделение и строка формул ─────────────

  private onSelect(): void {
    this.updateSelectionUi()
    this.ribbon.update()
    this.queueStats()
  }

  private updateSelectionUi(): void {
    if (!this.grid || !this.m) return
    const g = this.grid.range
    const a = this.grid.active
    const single = g.r1 === g.r2 && g.c1 === g.c2
    const full = g.r1 === 0 && g.r2 === MAX_ROWS - 1
    const fullR = g.c1 === 0 && g.c2 === MAX_COLS - 1
    if (document.activeElement !== this.nameBox) {
      this.nameBox.value = single || this.wb.mergeAt(this.m, a.r, a.c) ? addr(a.r, a.c) : full ? `${colName(g.c1)}:${colName(g.c2)}` : fullR ? `${g.r1 + 1}:${g.r2 + 1}` : rangeStr(g)
    }
    if (!this.grid.editing && document.activeElement !== this.formulaInput) this.formulaInput.value = this.wb.editText(this.m, a.r, a.c)
  }

  goTo(text: string): void {
    let s = text.trim()
    const bang = s.lastIndexOf('!')
    if (bang > 0) {
      const sheet = this.wb.byName(s.slice(0, bang).replace(/^'|'$/g, ''))
      if (sheet) this.switchSheet(sheet)
      s = s.slice(bang + 1)
    }
    const rg = parseRange(s)
    const one = parseAddr(s)
    if (rg) this.grid.selectRect(rg)
    else if (one) this.grid.selectRect({ r1: one.r, c1: one.c, r2: one.r, c2: one.c })
    else toast(t('xl.goto.bad'), 'error')
    this.grid.focus()
  }

  private queueStats(): void {
    clearTimeout(this.statsTimer)
    this.statsTimer = window.setTimeout(() => this.updateStats(), 80)
  }

  private updateStats(): void {
    if (!this.grid || !this.m) return
    const used = this.wb.usedRange(this.m)
    let count = 0
    let nums = 0
    let sum = 0
    let min = Infinity
    let max = -Infinity
    let budget = 200_000
    for (const g of this.grid.ranges) {
      const r2 = Math.min(g.r2, used.rows - 1)
      const c2 = Math.min(g.c2, used.cols - 1)
      for (let r = g.r1; r <= r2 && budget > 0; r++) {
        if (!this.m.rows.size(r)) continue
        for (let c = g.c1; c <= c2 && budget > 0; c++, budget--) {
          const v = this.wb.value(this.m, r, c)
          if (v === null || v === undefined || v === '') continue
          count++
          if (typeof v === 'number') {
            nums++
            sum += v
            if (v < min) min = v
            if (v > max) max = v
          }
        }
      }
    }
    const fmt = (n: number): string => new Intl.NumberFormat(getLang() === 'ru' ? 'ru-RU' : 'en-US', { maximumFractionDigits: 4 }).format(n)
    const parts: string[] = []
    if (count > 1) parts.push(`${t('xl.stat.count')}: ${count}`)
    if (nums > 1) parts.push(`${t('xl.stat.sum')}: ${fmt(sum)}`, `${t('xl.stat.avg')}: ${fmt(sum / nums)}`, `${t('xl.stat.min')}: ${fmt(min)}`, `${t('xl.stat.max')}: ${fmt(max)}`)
    this.statusStats.textContent = parts.join('    ')
  }

  // ───────────── команды: форматирование ─────────────

  activeStyle(): Style {
    if (!this.wb || !this.m || !this.grid) return {}
    return this.wb.styleAt(this.m, this.grid.active.r, this.grid.active.c)
  }

  private selectedRows(limit = 2000): number[] {
    const out: number[] = []
    for (const g of this.grid.ranges) for (let r = g.r1; r <= Math.min(g.r2, g.r1 + limit); r++) out.push(r)
    return out
  }

  private selectedCols(limit = 500): number[] {
    const out: number[] = []
    for (const g of this.grid.ranges) for (let c = g.c1; c <= Math.min(g.c2, g.c1 + limit); c++) out.push(c)
    return out
  }

  stylePatch(patch: Partial<Record<keyof Style, unknown>>): void {
    this.wb.applyStyle(this.m, this.grid.ranges, patch)
    if ('wrap' in patch || 'fs' in patch) this.grid.fitWrappedRows(this.selectedRows(300))
    this.grid.focus()
  }

  toggle(key: 'b' | 'i' | 'u' | 'st' | 'wrap'): void {
    const on = !this.activeStyle()[key]
    this.stylePatch({ [key]: on ? 1 : null })
  }

  fontSize(n: number): void {
    this.stylePatch({ fs: n === 11 ? null : n })
  }

  setBorder(kind: 'all' | 'outer' | 'thickOuter' | 'top' | 'bottom' | 'left' | 'right' | 'bottomThick' | 'doubleBottom' | 'none'): void {
    for (const g of this.grid.ranges) {
      this.wb.applyStyle(this.m, [g], (_s, r, c) => {
        const top = r === g.r1
        const bottom = r === g.r2
        const left = c === g.c1
        const right = c === g.c2
        const p: Record<string, unknown> = {}
        switch (kind) {
          case 'all':
            Object.assign(p, { bt: thin, bb: thin, bl: thin, br: thin })
            break
          case 'outer':
          case 'thickOuter': {
            const b = kind === 'outer' ? thin : medium
            if (top) p.bt = b
            if (bottom) p.bb = b
            if (left) p.bl = b
            if (right) p.br = b
            break
          }
          case 'top':
            if (top) p.bt = thin
            break
          case 'bottom':
            if (bottom) p.bb = thin
            break
          case 'left':
            if (left) p.bl = thin
            break
          case 'right':
            if (right) p.br = thin
            break
          case 'bottomThick':
            if (bottom) p.bb = thick
            break
          case 'doubleBottom':
            if (bottom) p.bb = double
            break
          case 'none':
            Object.assign(p, { bt: null, bb: null, bl: null, br: null })
            break
        }
        return p
      })
    }
    this.grid.focus()
  }

  mergeCmd(kind: 'center' | 'merge' | 'unmerge'): void {
    const ranges = this.grid.ranges
    this.wb.tx('merge', this.m, () => {
      for (const g of ranges) {
        if (kind === 'unmerge') this.wb.unmerge(this.m, g)
        else {
          this.wb.merge(this.m, g)
          if (kind === 'center') this.wb.applyStyle(this.m, [g], { ha: 'center' })
        }
      }
    })
    this.grid.selectRect(this.grid.range)
    this.grid.focus()
  }

  setFormat(fmt: string): void {
    this.stylePatch({ fmt: fmt === 'General' ? null : fmt })
  }

  async customFormat(): Promise<void> {
    const cur = this.activeStyle().fmt ?? 'General'
    const v = await askText(t('xl.fmt.custom'), t('xl.fmt.customHint'), cur)
    if (v !== null) this.setFormat(v.trim() || 'General')
    else this.ribbon.update()
  }

  decimals(delta: number): void {
    const s = this.activeStyle()
    let base = s.fmt && s.fmt !== 'General' ? s.fmt : ''
    if (!base) {
      const v = this.wb.value(this.m, this.grid.active.r, this.grid.active.c)
      const dec = typeof v === 'number' ? (String(+v.toFixed(10)).split('.')[1] ?? '').length : 0
      base = dec > 0 ? `0.${'0'.repeat(dec)}` : '0'
    }
    const re = /0(?:\.(0*))?(?![0#.,])/
    const m = re.exec(base)
    if (!m) return
    const cur = (m[1] ?? '').length
    const next = Math.max(0, Math.min(15, cur + delta))
    this.setFormat(base.replace(re, next ? `0.${'0'.repeat(next)}` : '0'))
  }

  // ───────────── команды: строки, столбцы, данные ─────────────

  insertRC(axis: 'row' | 'col', after: boolean): void {
    const g = this.grid.range
    const count = axis === 'row' ? g.r2 - g.r1 + 1 : g.c2 - g.c1 + 1
    const at = axis === 'row' ? (after ? g.r2 + 1 : g.r1) : after ? g.c2 + 1 : g.c1
    this.wb.insert(this.m, axis, at, Math.min(count, 1000))
    this.grid.focus()
  }

  deleteRC(axis: 'row' | 'col'): void {
    const g = this.grid.range
    const count = axis === 'row' ? g.r2 - g.r1 + 1 : g.c2 - g.c1 + 1
    this.wb.remove(this.m, axis, axis === 'row' ? g.r1 : g.c1, Math.min(count, 1000))
    this.grid.focus()
  }

  async sizeCmd(axis: 'row' | 'col'): Promise<void> {
    const a = this.grid.active
    const cur = axis === 'row' ? this.m.rows.size(a.r) : this.m.cols.size(a.c)
    const v = await askNumber(t(axis === 'row' ? 'xl.format.rowHeight' : 'xl.format.colWidth'), t('xl.format.pixels'), cur)
    if (v === null) return
    if (axis === 'row') this.wb.setRowHeight(this.m, this.selectedRows(), v)
    else this.wb.setColWidth(this.m, this.selectedCols(), v)
    this.grid.focus()
  }

  autoFit(axis: 'row' | 'col'): void {
    this.wb.tx('autofit', this.m, () => {
      if (axis === 'row') for (const r of this.selectedRows(500)) this.wb.setRowHeight(this.m, [r], this.grid.fitHeight(r))
      else for (const c of this.selectedCols(200)) this.wb.setColWidth(this.m, [c], this.grid.fitWidth(c))
    })
    this.grid.focus()
  }

  hideCmd(axis: 'row' | 'col', hide: boolean): void {
    this.wb.setHidden(this.m, axis, axis === 'row' ? this.selectedRows() : this.selectedCols(), hide)
    this.grid.focus()
  }

  unhideAll(): void {
    const g = this.grid.range
    const rows = Array.from({ length: Math.min(2000, g.r2 - g.r1 + 3) }, (_, i) => Math.max(0, g.r1 - 1) + i)
    const cols = Array.from({ length: Math.min(500, g.c2 - g.c1 + 3) }, (_, i) => Math.max(0, g.c1 - 1) + i)
    this.wb.tx('unhide', this.m, () => {
      this.wb.setHidden(this.m, 'row', rows, false)
      this.wb.setHidden(this.m, 'col', cols, false)
    })
    this.grid.focus()
  }

  clearCmd(what: 'all' | 'contents' | 'formats'): void {
    this.wb.clear(this.m, this.grid.ranges, what)
    this.grid.focus()
  }

  autoSum(fn: string): void {
    const g = this.grid.range
    const a = this.grid.active
    const isNum = (r: number, c: number): boolean => r >= 0 && c >= 0 && typeof this.wb.value(this.m, r, c) === 'number'
    this.wb.tx('sum', this.m, () => {
      if (g.r1 === g.r2 && g.c1 === g.c2) {
        let r = a.r - 1
        while (isNum(r, a.c)) r--
        if (r + 1 <= a.r - 1) return void this.wb.setInput(this.m, a.r, a.c, `=${fn}(${rangeStr({ r1: r + 1, c1: a.c, r2: a.r - 1, c2: a.c })})`)
        let c = a.c - 1
        while (isNum(a.r, c)) c--
        if (c + 1 <= a.c - 1) return void this.wb.setInput(this.m, a.r, a.c, `=${fn}(${rangeStr({ r1: a.r, c1: c + 1, r2: a.r, c2: a.c - 1 })})`)
        this.wb.setInput(this.m, a.r, a.c, `=${fn}()`)
        return
      }
      if (g.r2 > g.r1) for (let c = g.c1; c <= g.c2; c++) this.wb.setInput(this.m, g.r2 + 1, c, `=${fn}(${rangeStr({ r1: g.r1, c1: c, r2: g.r2, c2: c })})`)
      else for (let r = g.r1; r <= g.r2; r++) this.wb.setInput(this.m, r, g.c2 + 1, `=${fn}(${rangeStr({ r1: r, c1: g.c1, r2: r, c2: g.c2 })})`)
    })
    const text = this.wb.raw(this.m, a.r, a.c)
    if (text === '=SUM()' || text === `=${fn}()`) this.grid.startEdit('edit')
    this.grid.focus()
  }

  private sortRect(): Rect {
    const g = this.grid.range
    const multi = g.r1 !== g.r2 || g.c1 !== g.c2
    if (multi && !(g.r1 === 0 && g.r2 === MAX_ROWS - 1) && !(g.c1 === 0 && g.c2 === MAX_COLS - 1)) return g
    return dataRegion(this.wb, this.m, this.grid.active.r, this.grid.active.c)
  }

  private headerGuess(rect: Rect): boolean {
    if (rect.r2 <= rect.r1) return false
    let strings = 0
    let numbersBelow = 0
    for (let c = rect.c1; c <= rect.c2; c++) {
      const top = this.wb.value(this.m, rect.r1, c)
      if (typeof top === 'string' && top !== '') strings++
      else if (typeof top === 'number') return false
      if (typeof this.wb.value(this.m, rect.r1 + 1, c) === 'number') numbersBelow++
    }
    return strings > 0 && (numbersBelow > 0 || strings === rect.c2 - rect.c1 + 1)
  }

  sortCmd(asc: boolean): void {
    const rect = this.sortRect()
    const col = this.grid.active.c >= rect.c1 && this.grid.active.c <= rect.c2 ? this.grid.active.c : rect.c1
    this.wb.sort(this.m, rect, col, asc, this.headerGuess(rect))
    this.grid.focus()
  }

  sortByColumn(col: number, asc: boolean): void {
    const rect = this.m.filter?.rect ?? this.sortRect()
    this.wb.sort(this.m, rect, col, asc, true)
  }

  async sortCustom(): Promise<void> {
    const rect = this.sortRect()
    const r = await sortDialog(rect, this.headerGuess(rect), (c) => `${colLabel(c)}${this.wb.display(this.m, rect.r1, c).t ? ` — ${this.wb.display(this.m, rect.r1, c).t}` : ''}`)
    if (r) this.wb.sort(this.m, rect, r.col, r.asc, r.header)
    this.grid.focus()
  }

  toggleFilter(): void {
    toggleFilter(this.wb, this.m, this.sortRect())
    this.grid.focus()
  }

  clearFilters(): void {
    clearFilters(this.wb, this.m)
  }

  freeze(kind: 'row' | 'col' | 'both' | 'none'): void {
    const a = this.grid.active
    if (kind === 'none') this.wb.setFreeze(this.m, 0, 0)
    else if (kind === 'row') this.wb.setFreeze(this.m, 1, this.m.freezeC)
    else if (kind === 'col') this.wb.setFreeze(this.m, this.m.freezeR, 1)
    else this.wb.setFreeze(this.m, a.r || 1, a.c || 1)
    this.grid.focus()
  }

  removeDuplicates(): void {
    const rect = this.sortRect()
    const header = this.headerGuess(rect)
    const seen = new Set<string>()
    const remove: number[] = []
    for (let r = rect.r1 + (header ? 1 : 0); r <= rect.r2; r++) {
      const key = Array.from({ length: rect.c2 - rect.c1 + 1 }, (_, i) => this.wb.display(this.m, r, rect.c1 + i).t).join('\u0001')
      if (seen.has(key)) remove.push(r)
      else seen.add(key)
    }
    if (!remove.length) {
      toast(t('xl.dedupe.none'), 'info')
      return
    }
    this.wb.structural('dedupe', () => {
      for (const r of remove.reverse()) this.wb.remove(this.m, 'row', r, 1)
    })
    toast(t('xl.dedupe.done', { n: remove.length }), 'success')
  }

  trimSpaces(): void {
    let n = 0
    this.wb.tx('trim', this.m, () => {
      const used = this.wb.usedRange(this.m)
      for (const g of this.grid.ranges) {
        for (let r = g.r1; r <= Math.min(g.r2, used.rows - 1); r++) {
          for (let c = g.c1; c <= Math.min(g.c2, used.cols - 1); c++) {
            const v = this.wb.raw(this.m, r, c)
            if (typeof v === 'string' && !this.wb.isFormula(this.m, r, c)) {
              const nv = v.replace(/\s+/g, ' ').trim()
              if (nv !== v) {
                this.wb.setRaw(this.m, r, c, nv)
                n++
              }
            }
          }
        }
      }
    })
    toast(t('xl.trim.done', { n }), 'info')
  }

  toggleGridlines(): void {
    this.grid.showGrid = !this.grid.showGrid
    this.grid.invalidate()
    this.ribbon.update()
  }

  undo(): void {
    this.wb.undo()
    this.grid.focus()
  }

  redo(): void {
    this.wb.redo()
    this.grid.focus()
  }

  // ───────────── условное форматирование ─────────────

  async cfAdd(kind: string): Promise<void> {
    const r = await cfDialog(kind, rangeStr(this.grid.range))
    if (!r) return
    const used = this.wb.usedRange(this.m)
    const g = { ...this.grid.range }
    g.r2 = Math.min(g.r2, Math.max(g.r1, used.rows - 1))
    g.c2 = Math.min(g.c2, Math.max(g.c1, used.cols - 1))
    const rule = { id: uid('cf'), range: g, ...r.rule } as CfRule
    this.wb.tx('cf', this.m, () => this.m.cf.push(rule))
    this.grid.focus()
  }

  cfClear(sheet: boolean): void {
    const ranges = this.grid.ranges
    this.wb.tx('cf', this.m, () => {
      this.m.cf = sheet ? [] : this.m.cf.filter((c) => !ranges.some((g) => c.range.r1 <= g.r2 && c.range.r2 >= g.r1 && c.range.c1 <= g.c2 && c.range.c2 >= g.c1))
    })
    this.grid.focus()
  }

  // ───────────── диаграммы и функции ─────────────

  async insertChart(type: ChartDef['type']): Promise<void> {
    const g = this.grid.range
    const multi = g.r1 !== g.r2 || g.c1 !== g.c2
    const range = multi ? { ...g, r2: Math.min(g.r2, Math.max(g.r1, this.wb.usedRange(this.m).rows - 1)), c2: Math.min(g.c2, Math.max(g.c1, this.wb.usedRange(this.m).cols - 1)) } : dataRegion(this.wb, this.m, this.grid.active.r, this.grid.active.c)
    const r = await chartDialog({ id: '', type, title: '', range, x: 0, y: 0, w: 0, h: 0, legend: true }, range)
    if (!r) return
    const z = this.grid.z
    const def: ChartDef = { id: uid('ch'), ...r, x: Math.round(this.grid.scrollX / z + 80), y: Math.round(this.grid.scrollY / z + 40), w: 440, h: 280 }
    this.wb.tx('chart', this.m, () => this.m.charts.push(def))
    this.charts.sync()
    this.charts.select(def.id)
  }

  private async editChart(def: ChartDef): Promise<void> {
    const r = await chartDialog(def, def.range)
    if (!r) return
    this.wb.tx('chart', this.m, () => Object.assign(def, r))
    this.charts.sync()
  }

  async insertFunction(): Promise<void> {
    const f = functionNames()
    const name = await functionDialog(f.en)
    if (!name) {
      this.grid.focus()
      return
    }
    const shown = getLang() === 'ru' ? (Object.entries((ruRU as unknown as { functions: Record<string, string> }).functions).find(([en]) => en === name)?.[1] ?? name) : name
    if (this.grid.editing) {
      const cur = this.formulaInput.value
      this.grid.setEditText(`${cur.startsWith('=') ? cur : '='}${shown}(`)
      this.formulaInput.value = `${cur.startsWith('=') ? cur : '='}${shown}(`
    } else this.grid.startEdit('edit', `=${shown}(`)
  }

  // ───────────── поиск и замена ─────────────

  openFind(replace: boolean): void {
    this.findBar.hidden = false
    this.replaceRow.hidden = !replace
    this.findInput.focus()
    this.findInput.select()
    this.updateFindCount()
  }

  closeFind(): void {
    this.findBar.hidden = true
    this.grid.focus()
  }

  private matcher(): ((text: string) => boolean) | null {
    const q = this.findInput.value
    if (!q) return null
    const needle = this.findCase ? q : q.toLowerCase()
    return (text: string): boolean => {
      const s = this.findCase ? text : text.toLowerCase()
      return this.findWhole ? s === needle : s.includes(needle)
    }
  }

  private forEachCell(fn: (r: number, c: number) => boolean | void): void {
    const used = this.wb.usedRange(this.m)
    for (let r = 0; r < used.rows; r++) for (let c = 0; c < used.cols; c++) if (fn(r, c) === false) return
  }

  private updateFindCount(): void {
    const match = this.matcher()
    if (!match) {
      this.findCount.textContent = ''
      return
    }
    let n = 0
    this.forEachCell((r, c) => {
      if (match(this.wb.display(this.m, r, c).t)) n++
    })
    this.findCount.textContent = n ? t('xl.find.count', { n }) : t('xl.find.none')
  }

  findNext(dir: 1 | -1): boolean {
    const match = this.matcher()
    if (!match) return false
    const used = this.wb.usedRange(this.m)
    const total = used.rows * used.cols
    if (!total) return false
    const a = this.grid.active
    const start = Math.min(a.r, used.rows - 1) * used.cols + Math.min(a.c, used.cols - 1)
    for (let k = 1; k <= total; k++) {
      const idx = (((start + dir * k) % total) + total) % total
      const r = Math.floor(idx / used.cols)
      const c = idx % used.cols
      if (match(this.wb.display(this.m, r, c).t)) {
        this.grid.selectRect({ r1: r, c1: c, r2: r, c2: c })
        return true
      }
    }
    toast(t('xl.find.none'), 'info')
    return false
  }

  private replaceIn(text: string): string {
    const q = this.findInput.value
    const rep = this.replaceInput.value
    const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return text.replace(new RegExp(this.findWhole ? `^${esc}$` : esc, this.findCase ? 'g' : 'gi'), () => rep)
  }

  replaceCurrent(): void {
    const match = this.matcher()
    if (!match) return
    const a = this.grid.active
    if (match(this.wb.display(this.m, a.r, a.c).t)) {
      this.wb.setInput(this.m, a.r, a.c, this.replaceIn(this.wb.editText(this.m, a.r, a.c)))
    }
    this.findNext(1)
    this.updateFindCount()
  }

  replaceAll(): void {
    const match = this.matcher()
    if (!match) return
    let n = 0
    this.wb.tx('replace', this.m, () => {
      this.forEachCell((r, c) => {
        if (match(this.wb.display(this.m, r, c).t)) {
          this.wb.setInput(this.m, r, c, this.replaceIn(this.wb.editText(this.m, r, c)))
          n++
        }
      })
    })
    toast(t('xl.find.replaced', { n }), n ? 'success' : 'info')
    this.updateFindCount()
  }

  // ───────────── контекстное меню ─────────────

  private showContext(e: MouseEvent, target: HeaderTarget): void {
    const items: MenuItem[] = []
    const clip = (): MenuItem[] => [
      { label: t('xl.cut'), icon: 'scissors', action: () => void this.grid.copy(true) },
      { label: t('xl.copy'), icon: 'copy', action: () => void this.grid.copy(false) },
      { label: t('xl.paste'), icon: 'clipboard', action: () => void this.grid.paste('all') },
      { label: t('xl.paste.values'), action: () => void this.grid.paste('values') }
    ]
    if (target === 'cell' || target === 'corner') {
      items.push(
        ...clip(),
        { separator: true },
        { label: t('xl.ctx.insRow'), action: () => this.insertRC('row', false) },
        { label: t('xl.ctx.insCol'), action: () => this.insertRC('col', false) },
        { label: t('xl.ctx.delRows'), action: () => this.deleteRC('row') },
        { label: t('xl.ctx.delCols'), action: () => this.deleteRC('col') },
        { separator: true },
        { label: t('xl.ctx.clear'), action: () => this.clearCmd('contents') },
        { label: t('xl.merge.all'), action: () => this.mergeCmd('center') },
        { label: t('xl.sort.asc'), action: () => this.sortCmd(true) },
        { label: t('xl.sort.desc'), action: () => this.sortCmd(false) },
        { label: t('xl.filter'), action: () => this.toggleFilter() }
      )
    } else {
      const axis = target === 'row' ? 'row' : 'col'
      items.push(
        ...clip(),
        { separator: true },
        { label: t(axis === 'row' ? 'xl.ctx.insRow' : 'xl.ctx.insCol'), action: () => this.insertRC(axis, false) },
        { label: t(axis === 'row' ? 'xl.ctx.delRows' : 'xl.ctx.delCols'), action: () => this.deleteRC(axis) },
        { label: t('xl.ctx.clear'), action: () => this.clearCmd('contents') },
        { separator: true },
        { label: t(axis === 'row' ? 'xl.format.rowHeight' : 'xl.format.colWidth'), action: () => void this.sizeCmd(axis) },
        { label: t(axis === 'row' ? 'xl.format.autoRow' : 'xl.format.autoCol'), action: () => this.autoFit(axis) },
        { label: t(axis === 'row' ? 'xl.format.hideRows' : 'xl.format.hideCols'), action: () => this.hideCmd(axis, true) },
        { label: t('xl.format.unhide'), action: () => this.unhideAll() }
      )
    }
    contextMenu(e.clientX, e.clientY, items)
  }

  // ───────────── печать и экспорт ─────────────

  private docName(): string {
    return this.path ? stripExt(baseName(this.path)) : this.m.name
  }

  async exportPdf(): Promise<void> {
    const out = await window.api.saveDialog({ defaultPath: `${this.docName()}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (!out) return
    try {
      const b = buildPrintHtml(this.wb, this.m, this.docName())
      const pdf = await window.api.printToPdf(b.html, { landscape: b.landscape, pageSize: 'A4', margins: { marginType: 'custom', top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 } })
      await window.api.writeFile(out, pdf)
      toast(t('xl.export.done', { name: baseName(out) }), 'success')
    } catch (err) {
      toast(t('xl.export.fail', { msg: String((err as Error).message ?? err) }), 'error')
    }
  }

  async print(): Promise<void> {
    try {
      await window.api.printHtml(buildPrintHtml(this.wb, this.m, this.docName()).html)
    } catch (err) {
      toast(t('xl.export.fail', { msg: String((err as Error).message ?? err) }), 'error')
    }
  }

  async exportCsvFile(): Promise<void> {
    const out = await window.api.saveDialog({ defaultPath: `${this.docName()}.csv`, filters: [{ name: 'CSV', extensions: ['csv'] }] })
    if (!out) return
    await window.api.writeFile(out, exportCsv(this.wb, this.m))
    toast(t('xl.export.done', { name: baseName(out) }), 'success')
  }

  // ───────────── клавиатура ─────────────

  /** Сочетания клавиш, вызванные из таблицы (не при вводе текста) */
  private shortcut(e: KeyboardEvent): boolean {
    if (this.grid.editing) return false
    const mod = e.ctrlKey || e.metaKey
    if (e.key === 'F5' || (mod && e.code === 'KeyG')) {
      this.nameBox.focus()
      return true
    }
    if (!mod) return false
    switch (e.code) {
      case 'KeyZ':
        if (e.shiftKey) this.redo()
        else this.undo()
        return true
      case 'KeyY':
        this.redo()
        return true
      case 'KeyB':
        this.toggle('b')
        return true
      case 'KeyI':
        this.toggle('i')
        return true
      case 'KeyU':
        this.toggle('u')
        return true
      case 'KeyL':
        if (e.shiftKey) {
          this.toggleFilter()
          return true
        }
        return false
      case 'Semicolon': {
        const a = this.grid.active
        const d = new Date()
        const pad = (n: number): string => String(n).padStart(2, '0')
        this.wb.setInput(this.m, a.r, a.c, e.shiftKey ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`)
        return true
      }
      case 'Equal':
      case 'NumpadAdd':
        if (e.shiftKey || e.code === 'NumpadAdd') {
          this.insertRC('row', false)
          return true
        }
        this.grid.setZoom(this.grid.z + 0.1)
        return true
      case 'Minus':
      case 'NumpadSubtract':
        if (e.shiftKey) return false
        this.deleteRC('row')
        return true
    }
    return false
  }

  handleKey(e: KeyboardEvent): boolean {
    if (!this.wb) return false
    const inside = this.root.contains(document.activeElement) || document.activeElement === document.body
    if (!inside) return false
    if (e.key === 'Escape' && !this.findBar.hidden && !this.grid.editing) {
      this.closeFind()
      return true
    }
    const mod = e.ctrlKey || e.metaKey
    if (!mod) return false
    switch (e.code) {
      case 'KeyF':
        this.openFind(false)
        return true
      case 'KeyH':
        this.openFind(true)
        return true
      case 'KeyP':
        void this.print()
        return true
    }
    return false
  }

  onHide(): void {
    this.grid?.resize()
  }

  onShow(): void {
    this.grid?.resize()
    this.grid?.refreshTheme()
    this.charts?.sync()
    this.charts?.place()
    this.grid?.focus()
  }

  onThemeChange(): void {
    this.grid?.refreshTheme()
    this.charts?.sync()
  }

  onLangChange(): void {
    this.ribbon.update()
  }

  focus(): void {
    this.grid?.focus()
  }

  destroy(): void {
    this.offLang?.()
    this.offChange?.()
    clearTimeout(this.statsTimer)
    this.ribbon?.destroy()
    this.charts?.destroy()
    this.grid?.destroy()
    this.wb?.hf?.destroy()
    void popover
    void applyFilter
  }
}
