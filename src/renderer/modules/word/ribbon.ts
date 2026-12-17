import type { EditorHost } from '../../core/editor'
import { compactPanel } from '../../core/ribbon-panel'
import type { Editor as TipEditor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { h } from '../../core/dom'
import { icon, type IconName } from '../../core/icons'
import { t, bind, onLangChange } from '../../core/i18n'
import { tip } from '../../core/tip'
import { contextMenu, type MenuItem } from '../../core/modal'
import { COLORS, DEFAULT_FONT, DEFAULT_SIZE, FONTS, FONT_SIZES, HIGHLIGHTS, PAGE_SIZES, type PageSizeName } from './model'
import { gridPicker, marginPresets, palette } from './dialogs'
import type { WordEditor } from './word-editor'

type StateFn = () => void

const LINE_HEIGHTS = [1, 1.15, 1.5, 2, 2.5, 3]

function tableAround(editor: TipEditor): { node: PMNode; pos: number } | null {
  const { $from } = editor.state.selection
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d)
    if (n.type.name === 'table') return { node: n, pos: $from.before(d) }
  }
  return null
}

export class Ribbon {
  readonly el = h('div', { class: 'w-ribbon' })
  private panels = new Map<string, HTMLElement>()
  private tabs = new Map<string, HTMLButtonElement>()
  private states: StateFn[] = []
  private current = 'home'
  private raf = 0
  private styleSel!: HTMLSelectElement
  private fontSel!: HTMLSelectElement
  private sizeInput!: HTMLInputElement
  private colorBar!: HTMLElement
  private hlBar!: HTMLElement
  private sizeSel!: HTMLSelectElement
  private spellBtn!: HTMLButtonElement
  private offLang: () => void

  private cleanups: (() => void)[] = []

  constructor(private w: WordEditor, host: EditorHost) {
    this.build(host)
    this.offLang = onLangChange(() => this.refreshLabels())
  }

  private get ed(): TipEditor {
    return this.w.editor
  }

  destroy(): void {
    for (const cleanup of this.cleanups) cleanup()
    this.offLang()
    cancelAnimationFrame(this.raf)
  }

  // ───────────── helpers ─────────────

  private btn(
    ic: IconName,
    nameKey: string,
    descKey: string | undefined,
    onClick: (el: HTMLButtonElement) => void,
    opts: { keys?: string; active?: () => boolean; enabled?: () => boolean } = {}
  ): HTMLButtonElement {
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

  private textBtn(ic: IconName, labelKey: string, descKey: string | undefined, onClick: (el: HTMLButtonElement) => void, opts: { keys?: string; enabled?: () => boolean } = {}): HTMLButtonElement {
    const b = h('button', { class: 'tb-btn label', onmousedown: (e: Event) => e.preventDefault() }, h('span', { html: icon(ic, 17), style: 'display:flex' }), bind(h('span'), labelKey))
    b.addEventListener('click', () => onClick(b))
    tip(b, labelKey, descKey, opts.keys)
    if (opts.enabled) this.states.push(() => (b.disabled = !opts.enabled!()))
    return b
  }

  private sep(): HTMLElement {
    return h('div', { class: 'tb-sep' })
  }

  private panel(id: string, ...children: (HTMLElement | null)[]): HTMLElement {
    const p = h('div', { class: 'w-panel', hidden: id !== this.current }, children.filter(Boolean) as HTMLElement[])
    this.cleanups.push(compactPanel(p))
    this.panels.set(id, p)
    return p
  }

  private chain(): ReturnType<TipEditor['chain']> {
    return this.ed.chain().focus()
  }

  // ───────────── сборка ─────────────

  private build(host: EditorHost): void {
    const tabDefs: [string, string][] = [
      ['home', 'word.tab.home'],
      ['insert', 'word.tab.insert'],
      ['layout', 'word.tab.layout'],
      ['table', 'word.tab.table']
    ]
    const tabBar = h('div', { class: 'w-tabs' })
    for (const [id, key] of tabDefs) {
      const b = h('button', { class: `w-tab ${id === 'table' ? 'ctx' : ''} ${id === this.current ? 'on' : ''}`, hidden: id === 'table', onclick: () => this.show(id) }, bind(h('span'), key))
      this.tabs.set(id, b)
      tabBar.append(b)
    }
    tabBar.append(h('div', { class: 'tb-spacer' }), ...this.rightTools())
    host.attachToolbar(tabBar, true)

    this.el.append(
      tabBar,
      this.panel('home', ...this.homeTools()),
      this.panel('insert', ...this.insertTools()),
      this.panel('layout', ...this.layoutTools()),
      this.panel('table', ...this.tableTools())
    )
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
    if (!this.w.editor) return
    const inTable = !!tableAround(this.ed)
    const tab = this.tabs.get('table')!
    tab.hidden = !inTable
    if (!inTable && this.current === 'table') this.show('home')
    for (const s of this.states) s()
    this.syncControls()
  }

  private refreshLabels(): void {
    this.syncControls()
  }

  // ───────────── главная ─────────────

  private homeTools(): HTMLElement[] {
    const ed = (): TipEditor => this.ed
    const undo = this.btn('undo', 'word.undo', 'word.undoDesc', () => this.chain().undo().run(), { keys: 'Ctrl+Z', enabled: () => ed().can().undo() })
    const redo = this.btn('redo', 'word.redo', 'word.redoDesc', () => this.chain().redo().run(), { keys: 'Ctrl+Y', enabled: () => ed().can().redo() })

    this.styleSel = h('select', { class: 'tb-select style-sel' }) as HTMLSelectElement
    this.styleSel.addEventListener('change', () => this.applyStyle(this.styleSel.value))
    tip(this.styleSel, 'word.style', 'word.styleDesc')
    this.styleSel.addEventListener('mousedown', () => void 0)

    this.fontSel = h('select', { class: 'tb-select font-sel' }, FONTS.map((f) => h('option', { value: f }, f))) as HTMLSelectElement
    this.fontSel.addEventListener('change', () => this.chain().setFontFamily(this.fontSel.value).run())
    tip(this.fontSel, 'word.font', 'word.fontDesc')

    this.sizeInput = h('input', { type: 'text', inputMode: 'decimal', list: 'ws-font-sizes' }) as HTMLInputElement
    const dl = h('datalist', { id: 'ws-font-sizes' }, FONT_SIZES.map((s) => h('option', { value: String(s) })))
    const applySize = (): void => {
      const v = parseFloat(this.sizeInput.value.replace(',', '.'))
      if (Number.isFinite(v) && v >= 1 && v <= 400) this.chain().setFontSize(`${v}pt`).run()
      else this.syncControls()
    }
    this.sizeInput.addEventListener('change', applySize)
    this.sizeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        applySize()
        this.ed.commands.focus()
      }
    })
    const step = (dir: number): void => {
      const cur = this.currentSize()
      const bigger = FONT_SIZES.filter((s) => (dir > 0 ? s > cur + 0.01 : s < cur - 0.01))
      const next = dir > 0 ? (bigger[0] ?? cur + 2) : (bigger[bigger.length - 1] ?? Math.max(1, cur - 1))
      this.chain().setFontSize(`${next}pt`).run()
    }
    const sizeBox = h('div', { class: 'w-size' }, this.btn('minus', 'word.sizeDown', undefined, () => step(-1)), this.sizeInput, this.btn('plus', 'word.sizeUp', undefined, () => step(1)), dl)
    tip(this.sizeInput, 'word.size', 'word.sizeDesc')

    const bold = this.btn('bold', 'word.bold', 'word.boldDesc', () => this.chain().toggleBold().run(), { keys: 'Ctrl+B', active: () => ed().isActive('bold') })
    const italic = this.btn('italic', 'word.italic', 'word.italicDesc', () => this.chain().toggleItalic().run(), { keys: 'Ctrl+I', active: () => ed().isActive('italic') })
    const underline = this.btn('underline', 'word.underline', 'word.underlineDesc', () => this.chain().toggleUnderline().run(), { keys: 'Ctrl+U', active: () => ed().isActive('underline') })
    const strike = this.btn('strike', 'word.strike', 'word.strikeDesc', () => this.chain().toggleStrike().run(), { active: () => ed().isActive('strike') })
    const sub = this.btn('type', 'word.sub', 'word.subDesc', () => this.chain().toggleSubscript().run(), { active: () => ed().isActive('subscript') })
    sub.innerHTML = '<span class="glyph">x<sub style="font-size:9px">2</sub></span>'
    const sup = this.btn('type', 'word.sup', 'word.supDesc', () => this.chain().toggleSuperscript().run(), { active: () => ed().isActive('superscript') })
    sup.innerHTML = '<span class="glyph">x<sup style="font-size:9px">2</sup></span>'

    const color = this.btn('type', 'word.color', 'word.colorDesc', (el) => {
      palette(el, COLORS, { noneLabel: t('word.noColor') }, (c) => (c ? this.chain().setColor(c).run() : this.chain().unsetColor().run()))
    })
    color.classList.add('has-bar')
    color.innerHTML = `<span class="glyph">A</span><span class="color-bar"></span>`
    this.colorBar = color.querySelector('.color-bar') as HTMLElement
    const hl = this.btn('highlighter', 'word.highlight', 'word.highlightDesc', (el) => {
      palette(el, HIGHLIGHTS, { noneLabel: t('word.noHighlight') }, (c) => (c ? this.chain().setHighlight({ color: c }).run() : this.chain().unsetHighlight().run()))
    })
    hl.classList.add('has-bar')
    hl.insertAdjacentHTML('beforeend', '<span class="color-bar" style="background:#fff176"></span>')
    this.hlBar = hl.querySelector('.color-bar') as HTMLElement
    const clear = this.btn('eraser', 'word.clearFormat', 'word.clearFormatDesc', () => this.chain().unsetAllMarks().clearNodes().run())

    const align = (kind: 'left' | 'center' | 'right' | 'justify', ic: IconName, key: string, keys: string): HTMLButtonElement =>
      this.btn(ic, key, 'word.alignDesc', () => this.chain().setTextAlign(kind).run(), { keys, active: () => ed().isActive({ textAlign: kind }) || (kind === 'left' && !['center', 'right', 'justify'].some((a) => ed().isActive({ textAlign: a }))) })
    const spacing = this.btn('sort', 'word.spacing', 'word.spacingDesc', (el) => this.spacingMenu(el))

    const bullets = this.btn('listUl', 'word.bullets', 'word.bulletsDesc', () => this.chain().toggleBulletList().run(), { keys: 'Ctrl+Shift+8', active: () => ed().isActive('bulletList') })
    const numbered = this.btn('listOl', 'word.numbered', 'word.numberedDesc', () => this.chain().toggleOrderedList().run(), { keys: 'Ctrl+Shift+7', active: () => ed().isActive('orderedList') })
    const outdent = this.btn('left', 'word.outdent', 'word.indentDesc', () => this.indent(-1), { keys: 'Shift+Tab' })
    const indent = this.btn('right', 'word.indent', 'word.indentDesc', () => this.indent(1), { keys: 'Tab' })

    return [
      undo,
      redo,
      this.sep(),
      this.styleSel,
      this.fontSel,
      sizeBox,
      this.sep(),
      bold,
      italic,
      underline,
      strike,
      sub,
      sup,
      this.sep(),
      color,
      hl,
      clear,
      this.sep(),
      align('left', 'alignLeft', 'word.alignLeft', 'Ctrl+L'),
      align('center', 'alignCenter', 'word.alignCenter', 'Ctrl+E'),
      align('right', 'alignRight', 'word.alignRight', 'Ctrl+R'),
      align('justify', 'alignJustify', 'word.alignJustify', 'Ctrl+J'),
      spacing,
      this.sep(),
      bullets,
      numbered,
      outdent,
      indent
    ]
  }

  private indent(dir: 1 | -1): void {
    const ed = this.ed
    if (ed.isActive('listItem')) {
      if (dir > 0) this.chain().sinkListItem('listItem').run()
      else this.chain().liftListItem('listItem').run()
    } else this.chain().changeIndent(dir * 36).run()
  }

  private applyStyle(v: string): void {
    const c = this.chain()
    if (v === 'p') c.setParagraph().run()
    else if (v === 'quote') c.setParagraph().setBlockquote().run()
    else if (v === 'code') c.setCodeBlock().run()
    else c.setHeading({ level: parseInt(v.slice(1), 10) as 1 | 2 | 3 | 4 }).run()
  }

  private spacingMenu(el: HTMLElement): void {
    const r = el.getBoundingClientRect()
    const cur = (this.ed.getAttributes('paragraph').lineHeight as number | null) ?? 1.15
    const items: MenuItem[] = LINE_HEIGHTS.map((v) => ({
      label: `${v.toFixed(v % 1 ? 2 : 1).replace(/0$/, '')}${Math.abs(cur - v) < 0.01 ? '  ✓' : ''}`,
      action: () => this.chain().setParagraphFormat({ lineHeight: v === 1.15 ? null : v }).run()
    }))
    items.push(
      { separator: true },
      { label: t('word.spacing.before'), action: () => this.chain().setParagraphFormat({ spaceBefore: 12 }).run() },
      { label: t('word.spacing.noBefore'), action: () => this.chain().setParagraphFormat({ spaceBefore: null }).run() },
      { label: t('word.spacing.after'), action: () => this.chain().setParagraphFormat({ spaceAfter: 12 }).run() },
      { label: t('word.spacing.noAfter'), action: () => this.chain().setParagraphFormat({ spaceAfter: 0 }).run() },
      { label: t('word.spacing.reset'), action: () => this.chain().setParagraphFormat({ spaceBefore: null, spaceAfter: null, lineHeight: null }).run() }
    )
    contextMenu(r.left, r.bottom + 4, items)
  }

  // ───────────── вставка ─────────────

  private insertTools(): HTMLElement[] {
    return [
      this.textBtn('table', 'word.insert.table', 'word.insert.tableDesc', (el) =>
        gridPicker(el, 10, 8, (c, r) => this.chain().insertTable({ rows: r, cols: c, withHeaderRow: false }).run())
      ),
      this.textBtn('image', 'word.insert.image', 'word.insert.imageDesc', () => void this.w.insertImage()),
      this.textBtn('link', 'word.insert.link', 'word.insert.linkDesc', () => void this.w.editLink(), { keys: 'Ctrl+K' }),
      this.sep(),
      this.textBtn('note', 'word.insert.footnote', 'word.insert.footnoteDesc', () => void this.w.addFootnote()),
      this.textBtn('list', 'word.insert.toc', 'word.insert.tocDesc', () => this.chain().insertToc().run()),
      this.sep(),
      this.textBtn('pageBreak', 'word.insert.pageBreak', 'word.insert.pageBreakDesc', () => this.chain().insertPageBreak().run(), { keys: 'Ctrl+Enter' }),
      this.textBtn('minus', 'word.insert.hr', 'word.insert.hrDesc', () => this.chain().setHorizontalRule().run()),
      this.textBtn('quote', 'word.insert.quote', 'word.insert.quoteDesc', () => this.chain().toggleBlockquote().run()),
      this.textBtn('text', 'word.insert.date', 'word.insert.dateDesc', () => this.chain().insertContent(new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })).run())
    ]
  }

  // ───────────── макет ─────────────

  private layoutTools(): HTMLElement[] {
    this.sizeSel = h(
      'select',
      { class: 'tb-select', style: 'width:130px' },
      (Object.keys(PAGE_SIZES) as PageSizeName[]).map((s) => h('option', { value: s }, `${s}`))
    ) as HTMLSelectElement
    this.sizeSel.addEventListener('change', () => this.w.patchSetup({ size: this.sizeSel.value as PageSizeName }))
    tip(this.sizeSel, 'word.pageSize', 'word.pageSizeDesc')

    const orient = this.textBtn('rotate', 'word.orientation', 'word.orientationDesc', () => this.w.patchSetup({ landscape: !this.w.setup.landscape }))
    const margins = this.textBtn('columns', 'word.margins', 'word.marginsDesc', (el) => {
      const r = el.getBoundingClientRect()
      const cur = this.w.setup.margins
      const items: MenuItem[] = marginPresets().map((p) => ({
        label: `${t(`word.margins.${p.key}`)}${JSON.stringify(cur) === JSON.stringify(p.margins) ? '  ✓' : ''}`,
        action: () => this.w.patchSetup({ margins: { ...p.margins } })
      }))
      items.push({ separator: true }, { label: t('word.margins.custom'), action: () => void this.w.openPageSetup() })
      contextMenu(r.left, r.bottom + 4, items)
    })
    const hf = this.textBtn('page', 'word.headerFooter', 'word.headerFooterDesc', () => void this.w.openHeaderFooter())
    const pn = this.textBtn('list', 'word.pageNumbers', 'word.pageNumbersDesc', (el) => {
      const r = el.getBoundingClientRect()
      const set = (pos: 'left' | 'center' | 'right' | null): void => {
        const f = { ...this.w.setup.footer }
        for (const k of ['left', 'center', 'right'] as const) f[k] = f[k].replace(/\{pages?\}/g, '').trim()
        if (pos) f[pos] = '{page}'
        this.w.patchSetup({ footer: f })
      }
      contextMenu(r.left, r.bottom + 4, [
        { label: t('word.pn.left'), action: () => set('left') },
        { label: t('word.pn.center'), action: () => set('center') },
        { label: t('word.pn.right'), action: () => set('right') },
        { separator: true },
        { label: t('word.pn.none'), action: () => set(null) }
      ])
    })
    const setupBtn = this.textBtn('settings', 'word.pageSetup', 'word.pageSetupDesc', () => void this.w.openPageSetup())
    return [this.sizeSel, orient, this.sep(), margins, hf, pn, this.sep(), setupBtn]
  }

  // ───────────── таблица ─────────────

  private tableTools(): HTMLElement[] {
    const can = (fn: (c: ReturnType<TipEditor['can']>) => boolean) => (): boolean => (this.w.editor ? fn(this.ed.can()) : false)
    const menuBtn = (ic: IconName, key: string, items: { icon?: IconName; key: string; run: () => void; ok: () => boolean }[]): HTMLButtonElement =>
      this.textBtn(ic, key, `${key}Desc`, (el) => {
        const r = el.getBoundingClientRect()
        contextMenu(
          r.left,
          r.bottom + 4,
          items.map((i) => ({ icon: i.icon, label: t(i.key), disabled: !i.ok(), action: i.run }))
        )
      })
    const b = (ic: IconName, key: string, run: () => void, enabled?: () => boolean): HTMLButtonElement => this.textBtn(ic, key, `${key}Desc`, run, { enabled })
    return [
      menuBtn('plus', 'word.table.insert', [
        { icon: 'up', key: 'word.table.rowAbove', run: () => this.chain().addRowBefore().run(), ok: can((c) => c.addRowBefore()) },
        { icon: 'down', key: 'word.table.rowBelow', run: () => this.chain().addRowAfter().run(), ok: can((c) => c.addRowAfter()) },
        { icon: 'left', key: 'word.table.colLeft', run: () => this.chain().addColumnBefore().run(), ok: can((c) => c.addColumnBefore()) },
        { icon: 'right', key: 'word.table.colRight', run: () => this.chain().addColumnAfter().run(), ok: can((c) => c.addColumnAfter()) }
      ]),
      menuBtn('minus', 'word.table.delete', [
        { key: 'word.table.delRow', run: () => this.chain().deleteRow().run(), ok: can((c) => c.deleteRow()) },
        { key: 'word.table.delCol', run: () => this.chain().deleteColumn().run(), ok: can((c) => c.deleteColumn()) },
        { icon: 'trash', key: 'word.table.delTable', run: () => this.chain().deleteTable().run(), ok: can((c) => c.deleteTable()) }
      ]),
      this.sep(),
      b('merge', 'word.table.merge', () => this.chain().mergeCells().run(), can((c) => c.mergeCells())),
      b('columns', 'word.table.split', () => this.chain().splitCell().run(), can((c) => c.splitCell())),
      b('heading', 'word.table.headerRow', () => this.chain().toggleHeaderRow().run(), can((c) => c.toggleHeaderRow())),
      this.sep(),
      this.textBtn('highlighter', 'word.table.cellColor', 'word.table.cellColorDesc', (el) =>
        palette(el, [...HIGHLIGHTS, '#ffffff', '#e5e7eb', '#cbd5e1', '#fecaca', '#bbf7d0', '#bfdbfe'], { noneLabel: t('word.noColor') }, (c) => this.chain().setCellAttribute('background', c).run())
      ),
      this.textBtn('grid', 'word.table.borders', 'word.table.bordersDesc', () => this.toggleBorders())
    ]
  }

  private toggleBorders(): void {
    const ed = this.ed
    const info = tableAround(ed)
    if (!info) return
    let anyBorder = false
    info.node.descendants((n) => {
      if ((n.type.name === 'tableCell' || n.type.name === 'tableHeader') && !n.attrs.noBorder) anyBorder = true
      return true
    })
    const tr = ed.state.tr
    info.node.descendants((n, pos) => {
      if (n.type.name === 'tableCell' || n.type.name === 'tableHeader') tr.setNodeMarkup(info.pos + 1 + pos, undefined, { ...n.attrs, noBorder: anyBorder })
      return true
    })
    ed.view.dispatch(tr)
    ed.view.focus()
  }

  // ───────────── справа ─────────────

  private rightTools(): HTMLElement[] {
    const find = this.btn('search', 'word.find', 'word.findDesc', () => this.w.openFind(false), { keys: 'Ctrl+F' })
    this.spellBtn = this.btn('check', 'word.spell', 'word.spellDesc', () => this.w.toggleSpell(), { active: () => this.w.spellOn })
    const exp = this.btn('download', 'word.export', 'word.exportDesc', (el) => {
      const r = el.getBoundingClientRect()
      contextMenu(Math.min(r.left, window.innerWidth - 230), r.bottom + 4, [
        { icon: 'pdf', label: t('word.export.pdf'), action: () => void this.w.exportPdf() },
        { icon: 'printer', label: t('word.export.print'), action: () => void this.w.print(), },
        { separator: true },
        { icon: 'text', label: t('word.export.html'), action: () => void this.w.exportAs('html') },
        { icon: 'text', label: t('word.export.txt'), action: () => void this.w.exportAs('txt') }
      ])
    })
    return [find, this.spellBtn, exp]
  }

  // ───────────── синхронизация ─────────────

  private currentSize(): number {
    const ed = this.ed
    const fs = ed.getAttributes('textStyle').fontSize as string | undefined
    if (fs && parseFloat(fs)) return parseFloat(fs)
    try {
      const { node } = ed.view.domAtPos(ed.state.selection.from)
      const el = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement
      if (el) return Math.round(parseFloat(getComputedStyle(el).fontSize) * 0.75 * 2) / 2
    } catch {
      /* ignore */
    }
    return DEFAULT_SIZE
  }

  private syncControls(): void {
    if (!this.w.editor) return
    const ed = this.ed

    // стили абзаца
    const opts: [string, string][] = [
      ['p', t('word.style.normal')],
      ['h1', t('word.style.h1')],
      ['h2', t('word.style.h2')],
      ['h3', t('word.style.h3')],
      ['h4', t('word.style.h4')],
      ['quote', t('word.style.quote')],
      ['code', t('word.style.code')]
    ]
    if (this.styleSel.options.length !== opts.length) this.styleSel.replaceChildren(...opts.map(([v, l]) => h('option', { value: v }, l)))
    else opts.forEach(([, l], i) => (this.styleSel.options[i].text = l))
    let cur = 'p'
    if (ed.isActive('heading')) cur = `h${Math.min(4, ed.getAttributes('heading').level as number)}`
    else if (ed.isActive('blockquote')) cur = 'quote'
    else if (ed.isActive('codeBlock')) cur = 'code'
    this.styleSel.value = cur

    // шрифт
    let font = ((ed.getAttributes('textStyle').fontFamily as string | undefined) ?? '').replace(/["']/g, '').split(',')[0].trim() || DEFAULT_FONT
    if (!FONTS.includes(font) && ![...this.fontSel.options].some((o) => o.value === font)) {
      this.fontSel.append(h('option', { value: font }, font))
    }
    this.fontSel.value = font

    if (document.activeElement !== this.sizeInput) this.sizeInput.value = String(this.currentSize()).replace('.', ',').replace(/,0$/, '')

    const col = (ed.getAttributes('textStyle').color as string | undefined) ?? '#111111'
    this.colorBar.style.background = col
    const hlc = (ed.getAttributes('highlight').color as string | undefined) ?? '#fff176'
    this.hlBar.style.background = hlc

    this.sizeSel.value = this.w.setup.size
  }
}
