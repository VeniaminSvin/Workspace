import type { EditorHost } from '../../core/editor'
import { compactPanel } from '../../core/ribbon-panel'
import { h } from '../../core/dom'
import { icon, type IconName } from '../../core/icons'
import { t, bind, getLang } from '../../core/i18n'
import { tip } from '../../core/tip'
import { contextMenu, type MenuItem } from '../../core/modal'
import type { Style } from './model'
import { palette } from './ui'
import type { ExcelEditor } from './excel-editor'

const FONTS = ['Calibri', 'Arial', 'Segoe UI', 'Times New Roman', 'Georgia', 'Verdana', 'Tahoma', 'Courier New', 'Consolas', 'Comic Sans MS', 'Impact']
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72]

export function numberFormats(): [string, string, string][] {
  const ru = getLang() === 'ru'
  return [
    ['general', 'xl.fmt.general', 'General'],
    ['number', 'xl.fmt.number', '0.00'],
    ['thousands', 'xl.fmt.thousands', '#,##0.00'],
    ['money', 'xl.fmt.money', ru ? '#,##0.00 "₽"' : '$#,##0.00'],
    ['percent', 'xl.fmt.percent', '0.00%'],
    ['date', 'xl.fmt.date', ru ? 'dd.mm.yyyy' : 'mm/dd/yyyy'],
    ['dateLong', 'xl.fmt.dateLong', 'd mmmm yyyy'],
    ['time', 'xl.fmt.time', 'hh:mm:ss'],
    ['text', 'xl.fmt.text', '@'],
    ['sci', 'xl.fmt.sci', '0.00E+00']
  ]
}

export class XRibbon {
  readonly el = h('div', { class: 'xl-ribbon' })
  private panels = new Map<string, HTMLElement>()
  private tabs = new Map<string, HTMLButtonElement>()
  private states: (() => void)[] = []
  private current = 'home'
  private raf = 0
  private fontSel!: HTMLSelectElement
  private sizeInput!: HTMLInputElement
  private fmtSel!: HTMLSelectElement
  private colorBar!: HTMLElement
  private fillBar!: HTMLElement

  private cleanups: (() => void)[] = []

  constructor(private x: ExcelEditor, host: EditorHost) {
    this.build(host)
  }

  destroy(): void {
    for (const cleanup of this.cleanups) cleanup()
    cancelAnimationFrame(this.raf)
  }

  // ───────────── помощники ─────────────

  private btn(ic: IconName, nameKey: string, descKey: string | undefined, onClick: (el: HTMLButtonElement) => void, opts: { keys?: string; active?: () => boolean; enabled?: () => boolean } = {}): HTMLButtonElement {
    const b = h('button', { class: 'tb-btn icon', html: icon(ic, 18), onmousedown: (e: Event) => e.preventDefault() })
    b.addEventListener('click', () => onClick(b))
    tip(b, nameKey, descKey, opts.keys)
    if (opts.active || opts.enabled) {
      this.states.push(() => {
        if (opts.active) b.classList.toggle('on', opts.active())
        if (opts.enabled) b.disabled = !opts.enabled()
      })
    }
    return b
  }

  private textBtn(ic: IconName, labelKey: string, descKey: string | undefined, onClick: (el: HTMLButtonElement) => void, opts: { keys?: string; menu?: boolean; enabled?: () => boolean; active?: () => boolean } = {}): HTMLButtonElement {
    const b = h('button', { class: 'tb-btn label', onmousedown: (e: Event) => e.preventDefault() }, h('span', { html: icon(ic, 17), style: 'display:flex' }), bind(h('span'), labelKey), opts.menu ? h('span', { html: icon('down', 12), style: 'display:flex;opacity:.6' }) : null)
    b.addEventListener('click', () => onClick(b))
    tip(b, labelKey, descKey, opts.keys)
    if (opts.enabled || opts.active) {
      this.states.push(() => {
        if (opts.enabled) b.disabled = !opts.enabled()
        if (opts.active) b.classList.toggle('on', opts.active())
      })
    }
    return b
  }

  private glyph(text: string, nameKey: string, descKey: string | undefined, onClick: () => void, opts: { active?: () => boolean } = {}): HTMLButtonElement {
    const b = h('button', { class: 'tb-btn icon', onmousedown: (e: Event) => e.preventDefault() }, h('span', { class: 'glyph' }, text))
    b.addEventListener('click', onClick)
    tip(b, nameKey, descKey)
    if (opts.active) this.states.push(() => b.classList.toggle('on', opts.active!()))
    return b
  }

  private sep(): HTMLElement {
    return h('div', { class: 'tb-sep' })
  }

  private menu(el: HTMLElement, items: MenuItem[]): void {
    const r = el.getBoundingClientRect()
    contextMenu(r.left, r.bottom + 4, items)
  }

  private panel(id: string, ...children: HTMLElement[]): HTMLElement {
    const p = h('div', { class: 'xl-panel', hidden: id !== this.current }, children)
    this.cleanups.push(compactPanel(p))
    this.panels.set(id, p)
    return p
  }

  private st = (): Style => this.x.activeStyle()

  // ───────────── сборка ─────────────

  private build(host: EditorHost): void {
    const defs: [string, string][] = [
      ['home', 'xl.tab.home'],
      ['insert', 'xl.tab.insert'],
      ['data', 'xl.tab.data'],
      ['view', 'xl.tab.view']
    ]
    const bar = h('div', { class: 'xl-tabs' })
    for (const [id, key] of defs) {
      const b = h('button', { class: `xl-tab ${id === this.current ? 'on' : ''}`, onclick: () => this.show(id) }, bind(h('span'), key))
      this.tabs.set(id, b)
      bar.append(b)
    }
    bar.append(h('div', { class: 'tb-spacer' }))
    host.attachToolbar(bar, true)
    this.el.append(bar, this.panel('home', ...this.home()), this.panel('insert', ...this.insert()), this.panel('data', ...this.data()), this.panel('view', ...this.view()))
  }

  show(id: string): void {
    this.current = id
    this.tabs.forEach((b, k) => b.classList.toggle('on', k === id))
    this.panels.forEach((p, k) => (p.hidden = k !== id))
  }

  update(): void {
    cancelAnimationFrame(this.raf)
    this.raf = requestAnimationFrame(() => this.refresh())
  }

  private refresh(): void {
    if (!this.x.wb) return
    for (const s of this.states) s()
    const s = this.st()
    this.fontSel.value = s.ff ?? 'Calibri'
    if (document.activeElement !== this.sizeInput) this.sizeInput.value = String(s.fs ?? 11)
    this.colorBar.style.background = s.color ?? 'var(--text)'
    this.fillBar.style.background = s.bg ?? 'transparent'
    const fmts = numberFormats()
    const labels = [...fmts.map(([v, k]) => [v, t(k)]), ['custom', t('xl.fmt.custom')]]
    Array.from(this.fmtSel.options).forEach((o, i) => {
      if (labels[i] && o.textContent !== labels[i][1]) o.textContent = labels[i][1]
    })
    const found = fmts.find((f) => f[2] === (s.fmt ?? 'General'))
    this.fmtSel.value = found ? found[0] : 'custom'
  }

  // ───────────── главная ─────────────

  private home(): HTMLElement[] {
    const x = this.x
    const undo = this.btn('undo', 'xl.undo', 'xl.undoDesc', () => x.undo(), { keys: 'Ctrl+Z', enabled: () => x.wb.canUndo })
    const redo = this.btn('redo', 'xl.redo', 'xl.redoDesc', () => x.redo(), { keys: 'Ctrl+Y', enabled: () => x.wb.canRedo })

    const paste = this.textBtn('clipboard', 'xl.paste', 'xl.pasteDesc', (el) =>
      this.menu(el, [
        { label: t('xl.paste.all'), action: () => void x.grid.paste('all') },
        { label: t('xl.paste.values'), action: () => void x.grid.paste('values') },
        { label: t('xl.paste.formats'), action: () => void x.grid.paste('formats') },
        { label: t('xl.paste.transpose'), action: () => void x.grid.paste('transpose') }
      ]),
      { keys: 'Ctrl+V', menu: true }
    )
    const cut = this.btn('scissors', 'xl.cut', 'xl.cutDesc', () => void x.grid.copy(true), { keys: 'Ctrl+X' })
    const copy = this.btn('copy', 'xl.copy', 'xl.copyDesc', () => void x.grid.copy(false), { keys: 'Ctrl+C' })

    this.fontSel = h('select', { class: 'tb-select font-sel' }, FONTS.map((f) => h('option', { value: f }, f))) as HTMLSelectElement
    this.fontSel.addEventListener('change', () => x.stylePatch({ ff: this.fontSel.value === 'Calibri' ? null : this.fontSel.value }))
    tip(this.fontSel, 'xl.font', 'xl.fontDesc')

    this.sizeInput = h('input', { type: 'text', inputMode: 'decimal', list: 'xl-font-sizes' }) as HTMLInputElement
    const dl = h('datalist', { id: 'xl-font-sizes' }, SIZES.map((s) => h('option', { value: String(s) })))
    const applySize = (): void => {
      const v = parseFloat(this.sizeInput.value.replace(',', '.'))
      if (Number.isFinite(v) && v >= 1 && v <= 400) x.fontSize(v)
      else this.update()
    }
    this.sizeInput.addEventListener('change', applySize)
    this.sizeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        applySize()
        x.grid.focus()
      }
    })
    const step = (dir: number): void => {
      const cur = this.st().fs ?? 11
      const next = dir > 0 ? (SIZES.find((s) => s > cur) ?? cur + 2) : ([...SIZES].reverse().find((s) => s < cur) ?? Math.max(1, cur - 1))
      x.fontSize(next)
    }
    const sizeBox = h('div', { class: 'w-size' }, this.btn('minus', 'xl.sizeDown', undefined, () => step(-1)), this.sizeInput, this.btn('plus', 'xl.sizeUp', undefined, () => step(1)), dl)
    tip(this.sizeInput, 'xl.size', 'xl.sizeDesc')

    const bold = this.btn('bold', 'xl.bold', 'xl.boldDesc', () => x.toggle('b'), { keys: 'Ctrl+B', active: () => !!this.st().b })
    const italic = this.btn('italic', 'xl.italic', 'xl.italicDesc', () => x.toggle('i'), { keys: 'Ctrl+I', active: () => !!this.st().i })
    const underline = this.btn('underline', 'xl.underline', 'xl.underlineDesc', () => x.toggle('u'), { keys: 'Ctrl+U', active: () => !!this.st().u })
    const strike = this.btn('strike', 'xl.strike', 'xl.strikeDesc', () => x.toggle('st'), { active: () => !!this.st().st })

    const color = this.btn('type', 'xl.color', 'xl.colorDesc', (el) => palette(el, { noneLabel: t('xl.noColor') }, (c) => x.stylePatch({ color: c })))
    color.classList.add('has-bar')
    color.insertAdjacentHTML('beforeend', '<span class="color-bar"></span>')
    this.colorBar = color.querySelector('.color-bar') as HTMLElement
    const fill = this.btn('paintBucket', 'xl.fill', 'xl.fillDesc', (el) => palette(el, { noneLabel: t('xl.noFill') }, (c) => x.stylePatch({ bg: c })))
    fill.classList.add('has-bar')
    fill.insertAdjacentHTML('beforeend', '<span class="color-bar"></span>')
    this.fillBar = fill.querySelector('.color-bar') as HTMLElement
    const borders = this.btn('borderAll', 'xl.borders', 'xl.bordersDesc', (el) =>
      this.menu(
        el,
        (['all', 'outer', 'thickOuter', 'top', 'bottom', 'left', 'right', 'bottomThick', 'doubleBottom', 'none'] as const).map((k) => ({ label: t(`xl.b.${k}`), action: () => x.setBorder(k) }))
      )
    )

    const align = (ha: 'left' | 'center' | 'right', ic: IconName, key: string): HTMLButtonElement => this.btn(ic, key, 'xl.alignDesc', () => x.stylePatch({ ha: this.st().ha === ha ? null : ha }), { active: () => this.st().ha === ha })
    const valign = (va: 'top' | 'middle' | 'bottom', ic: IconName, key: string): HTMLButtonElement => this.btn(ic, key, 'xl.valignDesc', () => x.stylePatch({ va: va === 'bottom' ? null : va }), { active: () => (this.st().va ?? 'bottom') === va })
    const wrap = this.btn('wrapText', 'xl.wrap', 'xl.wrapDesc', () => x.toggle('wrap'), { active: () => !!this.st().wrap })
    const merge = this.textBtn('merge', 'xl.merge', 'xl.mergeDesc', (el) =>
      this.menu(el, [
        { label: t('xl.merge.center'), action: () => x.mergeCmd('center') },
        { label: t('xl.merge.all'), action: () => x.mergeCmd('merge') },
        { label: t('xl.merge.unmerge'), action: () => x.mergeCmd('unmerge') }
      ]),
      { menu: true }
    )
    const indent = this.btn('right', 'xl.indent', 'xl.indentDesc', () => x.stylePatch({ ind: (this.st().ind ?? 0) + 1 }))
    const outdent = this.btn('left', 'xl.outdent', 'xl.indentDesc', () => x.stylePatch({ ind: Math.max(0, (this.st().ind ?? 0) - 1) || null }))

    this.fmtSel = h(
      'select',
      { class: 'tb-select fmt-sel' },
      [...numberFormats().map(([v, k]) => h('option', { value: v }, t(k))), h('option', { value: 'custom' }, t('xl.fmt.custom'))]
    ) as HTMLSelectElement
    this.fmtSel.addEventListener('change', () => {
      const v = this.fmtSel.value
      if (v === 'custom') void x.customFormat()
      else x.setFormat(numberFormats().find((f) => f[0] === v)![2])
    })
    tip(this.fmtSel, 'xl.numFmt', 'xl.numFmtDesc')
    const money = this.btn('dollar', 'xl.money', 'xl.moneyDesc', () => x.setFormat(numberFormats().find((f) => f[0] === 'money')![2]))
    const percent = this.btn('percent', 'xl.percent', 'xl.percentDesc', () => x.setFormat('0%'))
    const thousand = this.glyph('000', 'xl.thousand', 'xl.thousandDesc', () => x.setFormat('#,##0.00'))
    const decUp = this.glyph('.0→', 'xl.decInc', 'xl.decDesc', () => x.decimals(1))
    const decDown = this.glyph('←.0', 'xl.decDec', 'xl.decDesc', () => x.decimals(-1))

    const insert = this.textBtn('plus', 'xl.insert', 'xl.insertDesc', (el) =>
      this.menu(el, [
        { label: t('xl.insert.rowAbove'), action: () => x.insertRC('row', false) },
        { label: t('xl.insert.rowBelow'), action: () => x.insertRC('row', true) },
        { label: t('xl.insert.colLeft'), action: () => x.insertRC('col', false) },
        { label: t('xl.insert.colRight'), action: () => x.insertRC('col', true) }
      ]),
      { menu: true }
    )
    const del = this.textBtn('trash', 'xl.delete', 'xl.deleteDesc', (el) =>
      this.menu(el, [
        { label: t('xl.delete.rows'), action: () => x.deleteRC('row') },
        { label: t('xl.delete.cols'), action: () => x.deleteRC('col') },
        { label: t('xl.delete.sheet'), action: () => void x.deleteSheet(), danger: true }
      ]),
      { menu: true }
    )
    const format = this.textBtn('rows', 'xl.format', 'xl.formatDesc', (el) =>
      this.menu(el, [
        { label: t('xl.format.rowHeight'), action: () => void x.sizeCmd('row') },
        { label: t('xl.format.colWidth'), action: () => void x.sizeCmd('col') },
        { label: t('xl.format.autoRow'), action: () => x.autoFit('row') },
        { label: t('xl.format.autoCol'), action: () => x.autoFit('col') },
        { separator: true },
        { label: t('xl.format.hideRows'), action: () => x.hideCmd('row', true) },
        { label: t('xl.format.hideCols'), action: () => x.hideCmd('col', true) },
        { label: t('xl.format.unhide'), action: () => x.unhideAll() }
      ]),
      { menu: true }
    )

    const sum = this.textBtn('sigma', 'xl.sum', 'xl.sumDesc', (el) =>
      this.menu(el, [
        { label: t('xl.fn.sum'), action: () => x.autoSum('SUM') },
        { label: t('xl.fn.average'), action: () => x.autoSum('AVERAGE') },
        { label: t('xl.fn.count'), action: () => x.autoSum('COUNT') },
        { label: t('xl.fn.max'), action: () => x.autoSum('MAX') },
        { label: t('xl.fn.min'), action: () => x.autoSum('MIN') },
        { separator: true },
        { label: t('xl.fn.more'), action: () => void x.insertFunction() }
      ]),
      { menu: true }
    )
    const fillCmd = this.textBtn('down', 'xl.fillCmd', 'xl.fillCmdDesc', (el) =>
      this.menu(el, [
        { label: t('xl.fill.down'), action: () => x.grid.fillSelection('down') },
        { label: t('xl.fill.right'), action: () => x.grid.fillSelection('right') }
      ]),
      { menu: true }
    )
    const clear = this.textBtn('eraser', 'xl.clear', 'xl.clearDesc', (el) =>
      this.menu(el, [
        { label: t('xl.clear.all'), action: () => x.clearCmd('all') },
        { label: t('xl.clear.contents'), action: () => x.clearCmd('contents') },
        { label: t('xl.clear.formats'), action: () => x.clearCmd('formats') }
      ]),
      { menu: true }
    )
    const sortBtn = this.textBtn('sort', 'xl.sort', 'xl.sortDesc', (el) =>
      this.menu(el, [
        { label: t('xl.sort.asc'), action: () => x.sortCmd(true) },
        { label: t('xl.sort.desc'), action: () => x.sortCmd(false) },
        { label: t('xl.sort.custom'), action: () => void x.sortCustom() }
      ]),
      { menu: true }
    )
    const filter = this.textBtn('filter', 'xl.filter', 'xl.filterDesc', () => x.toggleFilter(), { active: () => !!x.m?.filter, keys: 'Ctrl+Shift+L' })
    const cf = this.textBtn('palette', 'xl.cf', 'xl.cfDesc', (el) => this.cfMenu(el), { menu: true })
    const find = this.textBtn('search', 'xl.find', 'xl.findDesc', () => x.openFind(false), { keys: 'Ctrl+F' })

    return [undo, redo, this.sep(), paste, cut, copy, this.sep(), this.fontSel, sizeBox, this.sep(), bold, italic, underline, strike, this.sep(), color, fill, borders, this.sep(), align('left', 'alignLeft', 'xl.alignLeft'), align('center', 'alignCenter', 'xl.alignCenter'), align('right', 'alignRight', 'xl.alignRight'), valign('top', 'vTop', 'xl.vTop'), valign('middle', 'vMiddle', 'xl.vMiddle'), valign('bottom', 'vBottom', 'xl.vBottom'), wrap, merge, outdent, indent, this.sep(), this.fmtSel, money, percent, thousand, decDown, decUp, this.sep(), insert, del, format, this.sep(), sum, fillCmd, clear, sortBtn, filter, cf, find]
  }

  private cfMenu(el: HTMLElement): void {
    const x = this.x
    this.menu(el, [
      { label: t('xl.cf.m.gt'), action: () => void x.cfAdd('gt') },
      { label: t('xl.cf.m.lt'), action: () => void x.cfAdd('lt') },
      { label: t('xl.cf.m.between'), action: () => void x.cfAdd('between') },
      { label: t('xl.cf.m.contains'), action: () => void x.cfAdd('contains') },
      { label: t('xl.cf.m.dup'), action: () => void x.cfAdd('dup') },
      { label: t('xl.cf.m.top'), action: () => void x.cfAdd('top') },
      { separator: true },
      { label: t('xl.cf.m.scale2'), action: () => void x.cfAdd('scale2') },
      { label: t('xl.cf.m.scale3'), action: () => void x.cfAdd('scale3') },
      { label: t('xl.cf.m.bar'), action: () => void x.cfAdd('bar') },
      { label: t('xl.cf.m.expr'), action: () => void x.cfAdd('expr') },
      { separator: true },
      { label: t('xl.cf.m.clearSel'), action: () => x.cfClear(false) },
      { label: t('xl.cf.m.clearSheet'), action: () => x.cfClear(true) }
    ])
  }

  // ───────────── вставка ─────────────

  private insert(): HTMLElement[] {
    const x = this.x
    const chart = (ic: IconName, key: string, type: string): HTMLButtonElement => this.textBtn(ic, key, 'xl.chart.desc', () => void x.insertChart(type as 'col'))
    return [
      chart('barChart', 'xl.chart.col', 'col'),
      chart('list', 'xl.chart.bar', 'bar'),
      chart('chart', 'xl.chart.line', 'line'),
      chart('chart', 'xl.chart.area', 'area'),
      chart('pieChart', 'xl.chart.pie', 'pie'),
      chart('pieChart', 'xl.chart.doughnut', 'doughnut'),
      chart('grid', 'xl.chart.scatter', 'scatter'),
      this.sep(),
      this.textBtn('sigma', 'xl.fn.insert', 'xl.fn.insertDesc', () => void x.insertFunction()),
      this.textBtn('plus', 'xl.insert.sheet', 'xl.insert.sheetDesc', () => x.addSheet()),
      this.sep(),
      this.textBtn('rows', 'xl.insert.rowAbove', undefined, () => x.insertRC('row', false)),
      this.textBtn('columns', 'xl.insert.colLeft', undefined, () => x.insertRC('col', false))
    ]
  }

  // ───────────── данные ─────────────

  private data(): HTMLElement[] {
    const x = this.x
    return [
      this.textBtn('sort', 'xl.sort.asc', 'xl.sortDesc', () => x.sortCmd(true)),
      this.textBtn('sort', 'xl.sort.desc', 'xl.sortDesc', () => x.sortCmd(false)),
      this.textBtn('sort', 'xl.sort.custom', 'xl.sortDesc', () => void x.sortCustom()),
      this.sep(),
      this.textBtn('filter', 'xl.filter', 'xl.filterDesc', () => x.toggleFilter(), { active: () => !!x.m?.filter }),
      this.textBtn('x', 'xl.filter.clearAll', 'xl.filter.clearAllDesc', () => x.clearFilters()),
      this.sep(),
      this.textBtn('snowflake', 'xl.freeze', 'xl.freezeDesc', (el) =>
        this.menu(el, [
          { label: t('xl.freeze.row'), action: () => x.freeze('row') },
          { label: t('xl.freeze.col'), action: () => x.freeze('col') },
          { label: t('xl.freeze.both'), action: () => x.freeze('both') },
          { label: t('xl.freeze.none'), action: () => x.freeze('none') }
        ]),
        { menu: true }
      ),
      this.sep(),
      this.textBtn('copy', 'xl.dedupe', 'xl.dedupeDesc', () => x.removeDuplicates()),
      this.textBtn('trash', 'xl.trimSpaces', 'xl.trimSpacesDesc', () => x.trimSpaces())
    ]
  }

  // ───────────── вид ─────────────

  private view(): HTMLElement[] {
    const x = this.x
    return [
      this.textBtn('grid', 'xl.gridlines', 'xl.gridlinesDesc', () => x.toggleGridlines(), { active: () => x.grid?.showGrid ?? true }),
      this.sep(),
      this.textBtn('zoomIn', 'xl.zoomIn', undefined, () => x.grid.setZoom(x.grid.z + 0.1), { keys: 'Ctrl+=' }),
      this.textBtn('zoomOut', 'xl.zoomOut', undefined, () => x.grid.setZoom(x.grid.z - 0.1), { keys: 'Ctrl+-' }),
      this.textBtn('search', 'xl.zoom100', undefined, () => x.grid.setZoom(1)),
      this.sep(),
      this.textBtn('snowflake', 'xl.freeze', 'xl.freezeDesc', (el) =>
        this.menu(el, [
          { label: t('xl.freeze.row'), action: () => x.freeze('row') },
          { label: t('xl.freeze.col'), action: () => x.freeze('col') },
          { label: t('xl.freeze.both'), action: () => x.freeze('both') },
          { label: t('xl.freeze.none'), action: () => x.freeze('none') }
        ]),
        { menu: true }
      ),
      this.sep(),
      this.textBtn('printer', 'xl.print', 'xl.printDesc', () => void x.print(), { keys: 'Ctrl+P' }),
      this.textBtn('download', 'xl.exportPdf', 'xl.exportPdfDesc', () => void x.exportPdf()),
      this.textBtn('download', 'xl.exportCsv', 'xl.exportCsvDesc', () => void x.exportCsvFile())
    ]
  }
}
