import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { FileFilter } from '../../../shared/types'
import type { Editor, EditorHost, LoadContext } from '../../core/editor'
import { clamp, debounce, h, clear, uid } from '../../core/dom'
import { icon, type IconName } from '../../core/icons'
import { bind, onLangChange, t } from '../../core/i18n'
import { getSettings, onSettings, patchSettings } from '../../core/state'
import { modal } from '../../core/modal'
import { tip } from '../../core/tip'
import {
  type Annot,
  type Pt,
  type Rect,
  NOTE_SIZE,
  annotBounds,
  extractWsAnnots,
  hasWsMarker,
  writeAnnots
} from './annots'
import { PageView } from './page-view'
import { CSS_UNITS, PdfPasswordCancelled, openPdf } from './pdfjs'
import { PdfSearch, type Hit } from './pdf-search'
import { drawSignature, type SignatureChoice } from './signature'
import '../../locales/pdf'
import './pdf.css'

const PAD = 22
const GAP = 14
const MIN_K = 0.25 * CSS_UNITS
const MAX_K = 6 * CSS_UNITS
const HL_COLORS = ['#ffe94a', '#8fe36b', '#6cc6ff', '#ff9ec2', '#ffb35c']
const INK_COLORS = ['#111111', '#e11d48', '#2563eb', '#16a34a']
const INK_WIDTHS = [1.5, 3, 6]
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6]

type Tool = 'select' | 'highlight' | 'note' | 'draw'
type ZoomMode = 'width' | 'page' | 'custom'
type SideTab = 'thumbs' | 'outline' | 'notes'

interface Anchor {
  i: number
  fx: number
  fy: number
  vx: number
  vy: number
}

interface OutlineNode {
  title: string
  dest?: unknown
  url?: string | null
  items?: OutlineNode[]
}

export class PdfEditor implements Editor {
  readonly kind = 'pdf' as const
  readonly defaultExt = 'pdf'
  readonly root = h('div', { class: 'pdf-editor' })

  private host!: EditorHost
  private pdf: PDFDocumentProxy | null = null
  private search: PdfSearch | null = null
  private baseBytes: Uint8Array = new Uint8Array()
  private annots: Annot[] = []
  private history: Annot[][] = []
  private future: Annot[][] = []
  private pages: PageView[] = []
  private pagesReady = false
  private k = CSS_UNITS
  private zoomMode: ZoomMode = 'width'
  private tool: Tool = 'select'
  private hlColor = HL_COLORS[0]
  private inkColor = INK_COLORS[0]
  private inkWidth = INK_WIDTHS[1]
  private selectedId: string | null = null
  private pendingSig: SignatureChoice | null = null
  private current = 0
  private visible = false
  private destroyed = false
  private raf = 0
  private activeRenders = 0
  private lastLayoutW = 0
  private laidOut = false
  private lastLayoutH = 0

  // DOM
  private scroller!: HTMLElement
  private inner!: HTMLElement
  private sidebar!: HTMLElement
  private sideBody!: HTMLElement
  private sideTab: SideTab = 'thumbs'
  private pageInput!: HTMLInputElement
  private pageTotal!: HTMLElement
  private zoomSelect!: HTMLSelectElement
  private toolOpts!: HTMLElement
  private searchBar!: HTMLElement
  private searchInput!: HTMLInputElement
  private searchCount!: HTMLElement
  private searchCase = false
  private hits: Hit[] = []
  private hitIndex = -1
  private pop!: HTMLElement
  private popCleanup: (() => void) | null = null
  private toolBtns = new Map<Tool, HTMLElement>()
  private sigBtn!: HTMLElement
  private undoBtn!: HTMLButtonElement
  private redoBtn!: HTMLButtonElement
  private resizeObs?: ResizeObserver
  private offLang?: () => void
  private offSettings?: () => void
  private thumbObs?: IntersectionObserver
  private thumbDone = new Set<number>()
  private outlineBuilt = false
  private thumbsBuilt = false

  saveFilters(): FileFilter[] {
    return [{ name: 'PDF', extensions: ['pdf'] }]
  }

  // ───────────────────────── UI ─────────────────────────
  init(host: EditorHost): void {
    this.host = host
    const btn = (
      ic: IconName,
      nameKey: string,
      descKey: string | undefined,
      onclick: () => void,
      keys?: string,
      label?: string
    ): HTMLButtonElement => {
      const b = h(
        'button',
        { class: 'tb-btn' + (label ? '' : ' icon'), onclick },
        h('span', { html: icon(ic, 18) }),
        label ? bind(h('span'), label) : null
      )
      return tip(b, nameKey, descKey, keys)
    }

    const sideBtn = btn('sidebar', 'pdf.sidebar', 'pdf.sidebarDesc', () => this.toggleSidebar(), 'F4')
    sideBtn.classList.toggle('on', this.sidebarOn())

    this.pageInput = h('input', {
      class: 'tb-input page-input',
      type: 'text',
      inputMode: 'numeric',
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          const n = parseInt(this.pageInput.value, 10)
          if (Number.isFinite(n)) this.goToPage(n - 1)
          this.scroller.focus()
        }
        e.stopPropagation()
      },
      onfocus: () => this.pageInput.select()
    })
    this.pageTotal = h('span', { class: 'tb-label' }, '/ –')
    const prev = btn('up', 'pdf.prevPage', 'pdf.prevPageDesc', () => this.goToPage(this.current - 1))
    const next = btn('down', 'pdf.nextPage', 'pdf.nextPageDesc', () => this.goToPage(this.current + 1))

    this.zoomSelect = h('select', {
      class: 'tb-select zoom-select',
      onchange: () => {
        const v = this.zoomSelect.value
        if (v === 'width') this.setZoomMode('width')
        else if (v === 'page') this.setZoomMode('page')
        else this.setZoom(parseFloat(v) * CSS_UNITS)
      }
    })
    tip(this.zoomSelect, 'pdf.zoom', 'pdf.zoomDesc')
    const zout = btn('zoomOut', 'pdf.zoomOut', undefined, () => this.stepZoom(-1), 'Ctrl+−')
    const zin = btn('zoomIn', 'pdf.zoomIn', undefined, () => this.stepZoom(1), 'Ctrl+=')
    const fitW = btn('fitWidth', 'pdf.fitWidth', 'pdf.fitWidthDesc', () => this.setZoomMode('width'))
    const fitP = btn('page', 'pdf.fitPage', 'pdf.fitPageDesc', () => this.setZoomMode('page'))

    const toolBtn = (tool: Tool, ic: IconName, nameKey: string, descKey: string, keys?: string): HTMLElement => {
      const b = btn(ic, nameKey, descKey, () => this.setTool(this.tool === tool && tool !== 'select' ? 'select' : tool), keys)
      this.toolBtns.set(tool, b)
      return b
    }
    this.sigBtn = btn('signature', 'pdf.sign', 'pdf.signDesc', () => void this.openSignMenu())
    this.undoBtn = btn('undo', 'pdf.undo', 'pdf.undoDesc', () => this.undo(), 'Ctrl+Z')
    this.redoBtn = btn('redo', 'pdf.redo', undefined, () => this.redo(), 'Ctrl+Y')
    const searchBtn = btn('search', 'pdf.search', 'pdf.searchDesc', () => this.openSearch(), 'Ctrl+F')
    const saveBtn = tip(
      h(
        'button',
        { class: 'tb-btn save-btn', onclick: () => this.host.requestSave() },
        h('span', { html: icon('save', 17) }),
        bind(h('span'), 'common.save')
      ),
      'pdf.save',
      'pdf.saveDesc',
      'Ctrl+S'
    )

    const toolbar = h(
      'div',
      { class: 'toolbar pdf-toolbar' },
      sideBtn,
      h('div', { class: 'tb-sep' }),
      prev,
      this.pageInput,
      this.pageTotal,
      next,
      h('div', { class: 'tb-sep' }),
      zout,
      this.zoomSelect,
      zin,
      fitW,
      fitP,
      h('div', { class: 'tb-sep' }),
      toolBtn('select', 'pointer', 'pdf.tool.select', 'pdf.tool.selectDesc', 'Esc'),
      toolBtn('highlight', 'highlighter', 'pdf.tool.highlight', 'pdf.tool.highlightDesc'),
      toolBtn('note', 'note', 'pdf.tool.note', 'pdf.tool.noteDesc'),
      toolBtn('draw', 'pen', 'pdf.tool.draw', 'pdf.tool.drawDesc'),
      this.sigBtn,
      h('div', { class: 'tb-sep' }),
      this.undoBtn,
      this.redoBtn,
      h('div', { class: 'tb-sep' }),
      searchBtn,
      h('div', { class: 'tb-spacer' }),
      saveBtn
    )

    this.toolOpts = h('div', { class: 'toolopts', hidden: true })
    this.searchBar = this.buildSearchBar()
    this.pop = h('div', { class: 'pdf-pop', hidden: true })

    this.scroller = h('div', { class: 'pdf-scroll', tabIndex: 0 })
    this.inner = h('div', { class: 'pdf-inner' })
    this.scroller.append(this.inner)

    this.sideBody = h('div', { class: 'side-body' })
    const tabBtn = (tab: SideTab, ic: IconName, key: string): HTMLElement =>
      tip(
        h('button', {
          class: `side-tab ${this.sideTab === tab ? 'on' : ''}`,
          dataset: { tab },
          html: icon(ic, 17),
          onclick: () => this.setSideTab(tab)
        }),
        key
      )
    this.sidebar = h(
      'div',
      { class: 'pdf-side', hidden: !this.sidebarOn() },
      h('div', { class: 'side-tabs' }, tabBtn('thumbs', 'grid', 'pdf.thumbs'), tabBtn('outline', 'list', 'pdf.outline'), tabBtn('notes', 'note', 'pdf.notes')),
      this.sideBody
    )

    this.root.append(toolbar, this.toolOpts, this.searchBar, h('div', { class: 'pdf-body' }, this.sidebar, this.scroller), this.pop)
    this.buildZoomOptions()
    this.updateToolUi()
    this.updateHistoryUi()

    this.scroller.addEventListener('scroll', () => this.onScroll(), { passive: true })
    this.scroller.addEventListener('wheel', (e) => this.onWheel(e), { passive: false })
    this.scroller.addEventListener('pointerdown', (e) => this.onPointerDown(e))
    this.scroller.addEventListener('pointerup', (e) => this.onPointerUp(e))
    this.scroller.addEventListener('dblclick', () => undefined)
    this.resizeObs = new ResizeObserver(() => this.onResize())
    this.resizeObs.observe(this.scroller)
    this.offLang = onLangChange(() => {
      this.updateSearchCount()
      this.updateZoomUi()
      this.renderSideBody()
    })
    this.offSettings = onSettings((_s, keys) => {
      if (keys.includes('signatures')) this.refreshSignMenu?.()
    })
  }

  private sidebarOn(): boolean {
    return getSettings().pdfSidebar !== false
  }

  private buildZoomOptions(): void {
    clear(this.zoomSelect)
    this.zoomSelect.append(
      bind(h('option', { value: 'width' }), 'pdf.fitWidth'),
      bind(h('option', { value: 'page' }), 'pdf.fitPage')
    )
    for (const z of [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]) {
      this.zoomSelect.append(h('option', { value: String(z) }, `${Math.round(z * 100)}%`))
    }
    this.zoomSelect.append(h('option', { value: 'custom', hidden: true }, ''))
    this.updateZoomUi()
  }

  private updateZoomUi(): void {
    if (!this.zoomSelect) return
    const pct = Math.round((this.k / CSS_UNITS) * 100)
    const custom = this.zoomSelect.querySelector<HTMLOptionElement>('option[value="custom"]')!
    if (this.zoomMode === 'width') this.zoomSelect.value = 'width'
    else if (this.zoomMode === 'page') this.zoomSelect.value = 'page'
    else {
      const match = [...this.zoomSelect.options].find((o) => Math.abs(parseFloat(o.value) * 100 - pct) < 0.6)
      if (match) this.zoomSelect.value = match.value
      else {
        custom.textContent = `${pct}%`
        custom.hidden = false
        this.zoomSelect.value = 'custom'
      }
    }
    if (this.zoomMode !== 'custom' || this.zoomSelect.value !== 'custom') custom.hidden = true
    // в режиме подгонки показываем реальный процент в подписи пункта
    const w = this.zoomSelect.querySelector<HTMLOptionElement>('option[value="width"]')!
    const p = this.zoomSelect.querySelector<HTMLOptionElement>('option[value="page"]')!
    w.textContent = this.zoomMode === 'width' ? `${t('pdf.fitWidth')} (${pct}%)` : t('pdf.fitWidth')
    p.textContent = this.zoomMode === 'page' ? `${t('pdf.fitPage')} (${pct}%)` : t('pdf.fitPage')
  }

  // ───────────────────────── загрузка ─────────────────────────
  async load(data: Uint8Array | null, _ctx: LoadContext): Promise<void> {
    if (!data || !data.length) throw new Error(t('pdf.err.empty'))
    let bytes = data
    if (hasWsMarker(bytes)) {
      try {
        const r = await extractWsAnnots(bytes)
        bytes = r.stripped
        this.annots = r.annots
      } catch (e) {
        console.warn('ws annotations not extracted', e)
      }
    }
    this.baseBytes = bytes
    try {
      this.pdf = await openPdf(bytes, (wrong) => this.askPassword(wrong))
    } catch (e) {
      if (e instanceof PdfPasswordCancelled) throw new Error(t('pdf.err.password'))
      throw e
    }
    this.search = new PdfSearch(this.pdf)
    await this.buildPages()
    this.pageTotal.textContent = `/ ${this.pdf.numPages}`
    this.pageInput.value = '1'
    this.layoutAll()
    this.visible = this.visible || !this.root.closest('[hidden]')
    this.scheduleRender()
    this.renderSideBody()
    void this.loadRemainingPages()
  }

  private async askPassword(wrong: boolean): Promise<string | null> {
    const input = h('input', { class: 'input', type: 'password', autofocus: true })
    const m = modal({
      title: t('pdf.password.title'),
      body: h('div', { class: 'field' }, h('label', null, wrong ? t('pdf.password.wrong') : t('pdf.password.msg')), input),
      buttons: [
        { key: 'cancel', label: t('common.cancel') },
        { key: 'ok', label: t('common.ok'), primary: true }
      ],
      width: 420
    })
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') m.close('ok')
    })
    return (await m.result) === 'ok' ? input.value : null
  }

  private async buildPages(): Promise<void> {
    const pdf = this.pdf!
    const first = await pdf.getPage(1)
    const base = first.getViewport({ scale: 1 })
    const frag = document.createDocumentFragment()
    for (let i = 0; i < pdf.numPages; i++) {
      const pv = new PageView(i)
      if (i === 0) pv.setPage(first)
      else pv.setSize(base.width, base.height)
      this.pages.push(pv)
      frag.append(pv.el)
    }
    this.inner.append(frag)
    this.renderAnnotsFor(this.pages[0])
  }

  private async loadRemainingPages(): Promise<void> {
    const pdf = this.pdf!
    let changed = false
    const n = pdf.numPages
    for (let start = 1; start < n && !this.destroyed; start += 24) {
      const end = Math.min(n, start + 24)
      const batch = await Promise.all(
        Array.from({ length: end - start }, (_, j) => pdf.getPage(start + j + 1).catch(() => null))
      )
      if (this.destroyed) return
      batch.forEach((page, j) => {
        const pv = this.pages[start + j]
        if (!page || !pv) return
        const old = pv.size
        pv.setPage(page)
        if (Math.abs(old.w - pv.size.w) > 0.5 || Math.abs(old.h - pv.size.h) > 0.5) changed = true
        this.renderAnnotsFor(pv)
        this.renderSearchFor(pv)
      })
      if (changed) {
        this.layoutAll(this.captureAnchor(0, 0))
        changed = false
      }
      await new Promise((r) => setTimeout(r, 0))
    }
    this.pagesReady = true
    if (this.visible) this.buildThumbsIfNeeded()
    this.renderSideBody()
  }

  // ───────────────────────── компоновка и масштаб ─────────────────────────
  private onResize(): void {
    if (!this.pdf || !this.scroller.clientWidth) return
    if (this.scroller.clientWidth === this.lastLayoutW && this.scroller.clientHeight === this.lastLayoutH) return
    this.layoutAll(this.captureAnchor(0, 0))
  }

  private computeK(): number {
    const sc = this.scroller
    const pv = this.pages[this.current] ?? this.pages[0]
    if (!pv || !sc.clientWidth) return this.k
    if (this.zoomMode === 'width') return clamp((sc.clientWidth - PAD * 2) / pv.size.w, MIN_K, MAX_K)
    if (this.zoomMode === 'page') {
      const kw = (sc.clientWidth - PAD * 2) / pv.size.w
      const kh = (sc.clientHeight - PAD * 2) / pv.size.h
      return clamp(Math.min(kw, kh), MIN_K, MAX_K)
    }
    return this.k
  }

  private layoutAll(anchor?: Anchor | null): void {
    const sc = this.scroller
    if (!this.pages.length || !sc.clientWidth) return
    this.lastLayoutW = sc.clientWidth
    this.lastLayoutH = sc.clientHeight
    const a = anchor === undefined ? this.captureAnchor(0, 0) : anchor
    this.k = this.computeK()
    let maxW = 0
    for (const pv of this.pages) {
      pv.layout(this.k)
      maxW = Math.max(maxW, pv.width)
    }
    const W = Math.max(sc.clientWidth, maxW + PAD * 2)
    let y = PAD
    for (const pv of this.pages) {
      pv.place(Math.round((W - pv.width) / 2), y)
      y += pv.height + GAP
    }
    this.inner.style.width = `${W}px`
    this.inner.style.height = `${y - GAP + PAD}px`
    if (a) this.restoreAnchor(a)
    this.laidOut = true
    this.updateZoomUi()
    this.scheduleRender()
    this.updateCurrentPage()
  }

  private findPageAt(y: number): number {
    const pages = this.pages
    let lo = 0
    let hi = pages.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (pages[mid].top <= y) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  private captureAnchor(vx?: number, vy?: number): Anchor | null {
    if (!this.pages.length || !this.laidOut) return null
    const sc = this.scroller
    const ax = vx ?? sc.clientWidth / 2
    const ay = vy ?? sc.clientHeight / 2
    const x = sc.scrollLeft + ax
    const y = sc.scrollTop + ay
    const i = this.findPageAt(y)
    const pv = this.pages[i]
    return { i, fx: (x - pv.left) / (pv.width || 1), fy: (y - pv.top) / (pv.height || 1), vx: ax, vy: ay }
  }

  private restoreAnchor(a: Anchor): void {
    const pv = this.pages[a.i]
    if (!pv) return
    this.scroller.scrollTop = pv.top + a.fy * pv.height - a.vy
    this.scroller.scrollLeft = pv.left + a.fx * pv.width - a.vx
  }

  private setZoomMode(mode: 'width' | 'page'): void {
    this.zoomMode = mode
    this.layoutAll(this.captureAnchor(0, 0))
  }

  private setZoom(k: number, vx?: number, vy?: number): void {
    const anchor = this.captureAnchor(vx, vy)
    this.zoomMode = 'custom'
    this.k = clamp(k, MIN_K, MAX_K)
    // computeK() вернёт this.k в режиме custom
    this.layoutAll(anchor)
  }

  private stepZoom(dir: 1 | -1): void {
    const cur = this.k / CSS_UNITS
    const next =
      dir > 0 ? ZOOM_STEPS.find((z) => z > cur + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1] : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.01) ?? ZOOM_STEPS[0]
    this.setZoom(next * CSS_UNITS)
  }

  private onWheel(e: WheelEvent): void {
    if (!e.ctrlKey) return
    e.preventDefault()
    const r = this.scroller.getBoundingClientRect()
    this.setZoom(this.k * Math.exp(-e.deltaY * 0.0018), e.clientX - r.left, e.clientY - r.top)
  }

  // ───────────────────────── отрисовка ─────────────────────────
  private onScroll(): void {
    this.scheduleRender()
    this.updateCurrentPage()
  }

  private scheduleRender(): void {
    if (this.raf || this.destroyed) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      this.renderVisible()
    })
  }

  private renderVisible(): void {
    if (!this.visible || !this.pdf || !this.pages.length || !this.scroller.clientHeight) return
    const sc = this.scroller
    const top = sc.scrollTop
    const bottom = top + sc.clientHeight
    const margin = sc.clientHeight * 0.8
    const first = this.findPageAt(Math.max(0, top - margin))
    const center = top + sc.clientHeight / 2
    const queue: PageView[] = []
    let lastNear = first
    for (let i = first; i < this.pages.length; i++) {
      const pv = this.pages[i]
      if (pv.top > bottom + margin) break
      lastNear = i
      if (pv.page && (!pv.rendered || Math.abs(pv.renderedK - pv.k) > 1e-6) && !pv.rendering) queue.push(pv)
    }
    queue.sort((a, b) => Math.abs(a.top + a.height / 2 - center) - Math.abs(b.top + b.height / 2 - center))
    for (const pv of queue) {
      if (this.activeRenders >= 2) break
      this.activeRenders++
      void pv
        .render((l) => this.onLink(l))
        .finally(() => {
          this.activeRenders--
          this.scheduleRender()
        })
    }
    // освобождаем память у далёких страниц
    const keepFrom = this.findPageAt(Math.max(0, top - margin * 4))
    const keepTo = this.findPageAt(bottom + margin * 4)
    let renderedCount = 0
    for (const pv of this.pages) if (pv.rendered) renderedCount++
    if (renderedCount > 10) {
      for (let i = 0; i < this.pages.length; i++) {
        const pv = this.pages[i]
        if (pv.rendered && (i < keepFrom || i > keepTo)) pv.release()
      }
    }
    void lastNear
  }

  private updateCurrentPage(): void {
    if (!this.pages.length) return
    const sc = this.scroller
    const i = this.findPageAt(sc.scrollTop + sc.clientHeight * 0.35)
    if (i !== this.current) {
      this.current = i
      if (document.activeElement !== this.pageInput) this.pageInput.value = String(i + 1)
      this.markThumb()
    } else if (document.activeElement !== this.pageInput) {
      this.pageInput.value = String(i + 1)
    }
  }

  private goToPage(i: number): void {
    if (!this.pages.length) return
    const idx = clamp(i, 0, this.pages.length - 1)
    this.scroller.scrollTop = this.pages[idx].top - 10
  }

  private onLink(l: { url?: string; dest?: unknown }): void {
    if (l.url) void window.api.openExternal(l.url)
    else if (l.dest) void this.goToDest(l.dest)
  }

  private async goToDest(dest: unknown): Promise<void> {
    if (!this.pdf) return
    try {
      let explicit = dest
      if (typeof dest === 'string') explicit = await this.pdf.getDestination(dest)
      if (!Array.isArray(explicit)) return
      const ref = explicit[0]
      const idx = typeof ref === 'object' && ref !== null ? await this.pdf.getPageIndex(ref) : Number(ref)
      const pv = this.pages[idx]
      if (!pv) return
      let y = 0
      const mode = (explicit[1] as { name?: string } | null)?.name
      if ((mode === 'XYZ' || mode === 'FitH' || mode === 'FitBH') && pv.base) {
        const top = mode === 'XYZ' ? explicit[3] : explicit[2]
        if (typeof top === 'number') y = pv.ptToView(0, top)[1] * pv.k
      }
      this.scroller.scrollTop = pv.top + y - 10
    } catch (e) {
      console.warn('dest failed', e)
    }
  }

  // ───────────────────────── слой аннотаций ─────────────────────────
  private annotsOn(i: number): Annot[] {
    return this.annots.filter((a) => a.page === i)
  }

  private renderAnnotsFor(pv: PageView | undefined): void {
    if (!pv) return
    clear(pv.hlLayer)
    clear(pv.annotLayer)
    if (!pv.base) return
    for (const a of this.annotsOn(pv.index)) {
      const sel = a.id === this.selectedId
      if (a.type === 'highlight') {
        for (const r of a.rects ?? []) {
          const p = pv.pctRect(r)
          pv.hlLayer.append(
            h('div', { class: `hl ${sel ? 'sel' : ''}`, style: `left:${p.left};top:${p.top};width:${p.width};height:${p.height};background:${a.color}` })
          )
        }
        if (a.text) {
          const last = a.rects?.[a.rects.length - 1]
          if (last) {
            const p = pv.pctRect(last)
            pv.annotLayer.append(h('div', { class: 'hl-note', dataset: { aid: a.id }, style: `left:calc(${p.left} + ${p.width});top:${p.top}`, html: icon('note', 12) }))
          }
        }
      } else if (a.type === 'note' && a.rect) {
        const p = pv.pctRect(a.rect)
        pv.annotLayer.append(
          h('button', {
            class: `note-pin ${sel ? 'sel' : ''}`,
            dataset: { aid: a.id },
            style: `left:${p.left};top:${p.top};background:${a.color}`,
            html: icon('note', 14),
            title: a.text ?? ''
          })
        )
      } else if (a.type === 'ink' && a.strokes) {
        const ns = 'http://www.w3.org/2000/svg'
        const svg = document.createElementNS(ns, 'svg')
        svg.setAttribute('viewBox', `0 0 ${pv.size.w} ${pv.size.h}`)
        svg.setAttribute('preserveAspectRatio', 'none')
        svg.classList.add('ink')
        for (const s of a.strokes) {
          const d = s
            .map((pt, i) => {
              const [x, y] = pv.ptToView(pt[0], pt[1])
              return `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`
            })
            .join(' ')
          const hit = document.createElementNS(ns, 'path')
          hit.setAttribute('d', d)
          hit.setAttribute('class', 'ink-hit')
          hit.setAttribute('stroke-width', String(Math.max(a.lineWidth ?? 2, 9)))
          hit.dataset.aid = a.id
          const path = document.createElementNS(ns, 'path')
          path.setAttribute('d', d)
          path.setAttribute('class', `ink-path ${sel ? 'sel' : ''}`)
          path.setAttribute('stroke', a.color)
          path.setAttribute('stroke-width', String(a.lineWidth ?? 2))
          svg.append(path, hit)
        }
        pv.annotLayer.append(svg)
      } else if (a.type === 'signature' && a.rect && a.png) {
        const p = pv.pctRect(a.rect)
        const box = h(
          'div',
          { class: `sig-box ${sel ? 'sel' : ''}`, dataset: { aid: a.id }, style: `left:${p.left};top:${p.top};width:${p.width};height:${p.height}` },
          h('img', { src: a.png, draggable: false }),
          sel ? h('span', { class: 'sig-handle', dataset: { handle: 'se' } }) : null
        )
        pv.annotLayer.append(box)
      }
    }
  }

  private refreshPages(...idx: number[]): void {
    for (const i of new Set(idx)) this.renderAnnotsFor(this.pages[i])
    this.renderSideBody()
  }

  private refreshAllAnnots(): void {
    for (const pv of this.pages) this.renderAnnotsFor(pv)
    this.renderSideBody()
  }

  // ───────────────────────── изменение аннотаций ─────────────────────────
  private pushHistory(): void {
    this.history.push(structuredClone(this.annots))
    if (this.history.length > 100) this.history.shift()
    this.future = []
    this.updateHistoryUi()
  }

  private changed(...pages: number[]): void {
    this.refreshPages(...pages)
    this.host.markDirty()
    this.updateHistoryUi()
  }

  private addAnnot(a: Omit<Annot, 'id' | 'created'>, noHistory = false): Annot {
    if (!noHistory) this.pushHistory()
    const full: Annot = { ...a, id: uid('a'), created: Date.now() }
    this.annots.push(full)
    this.changed(full.page)
    return full
  }

  private deleteAnnot(id: string): void {
    const a = this.annots.find((x) => x.id === id)
    if (!a) return
    this.pushHistory()
    this.annots = this.annots.filter((x) => x.id !== id)
    if (this.selectedId === id) this.selectedId = null
    this.hidePop()
    this.changed(a.page)
  }

  private undo(): void {
    const prev = this.history.pop()
    if (!prev) return
    this.future.push(structuredClone(this.annots))
    this.annots = prev
    this.afterHistory()
  }

  private redo(): void {
    const next = this.future.pop()
    if (!next) return
    this.history.push(structuredClone(this.annots))
    this.annots = next
    this.afterHistory()
  }

  private afterHistory(): void {
    if (this.selectedId && !this.annots.some((a) => a.id === this.selectedId)) this.selectedId = null
    this.hidePop()
    this.refreshAllAnnots()
    this.host.markDirty()
    this.updateHistoryUi()
  }

  private updateHistoryUi(): void {
    if (!this.undoBtn) return
    this.undoBtn.disabled = !this.history.length
    this.redoBtn.disabled = !this.future.length
  }

  // ───────────────────────── инструменты ─────────────────────────
  private setTool(tool: Tool): void {
    this.tool = tool
    this.pendingSig = null
    this.hidePop()
    this.updateToolUi()
  }

  private updateToolUi(): void {
    for (const [tool, b] of this.toolBtns) b.classList.toggle('on', tool === this.tool && !this.pendingSig)
    this.sigBtn?.classList.toggle('on', !!this.pendingSig)
    const sc = this.scroller
    if (sc) {
      sc.classList.toggle('tool-highlight', this.tool === 'highlight')
      sc.classList.toggle('tool-draw', this.tool === 'draw')
      sc.classList.toggle('tool-note', this.tool === 'note')
      sc.classList.toggle('placing-sig', !!this.pendingSig)
    }
    this.renderToolOpts()
  }

  private colorRow(colors: string[], current: string, onPick: (c: string) => void): HTMLElement {
    const row = h('div', { class: 'color-row' })
    for (const c of colors) {
      const b = h('button', {
        class: `color-dot ${c.toLowerCase() === current.toLowerCase() ? 'on' : ''}`,
        style: `background:${c}`,
        onclick: () => {
          row.querySelectorAll('.color-dot').forEach((x) => x.classList.remove('on'))
          b.classList.add('on')
          onPick(c)
        }
      })
      row.append(b)
    }
    return row
  }

  private renderToolOpts(): void {
    if (!this.toolOpts) return
    clear(this.toolOpts)
    this.toolOpts.hidden = true
    if (this.pendingSig) {
      this.toolOpts.hidden = false
      this.toolOpts.append(
        h('span', { html: icon('signature', 16) }),
        bind(h('span', { class: 'opt-text' }), 'pdf.opt.placeSign'),
        h('button', { class: 'btn small', onclick: () => this.setTool('select') }, t('common.cancel'))
      )
      return
    }
    if (this.tool === 'highlight') {
      this.toolOpts.hidden = false
      this.toolOpts.append(
        bind(h('span', { class: 'opt-text' }), 'pdf.opt.highlight'),
        this.colorRow(HL_COLORS, this.hlColor, (c) => (this.hlColor = c))
      )
    } else if (this.tool === 'draw') {
      this.toolOpts.hidden = false
      const widths = h('div', { class: 'width-row' })
      INK_WIDTHS.forEach((w) => {
        const b = h('button', {
          class: `width-btn ${w === this.inkWidth ? 'on' : ''}`,
          onclick: () => {
            this.inkWidth = w
            widths.querySelectorAll('.width-btn').forEach((x) => x.classList.remove('on'))
            b.classList.add('on')
          }
        }, h('i', { style: `height:${Math.max(2, w)}px` }))
        widths.append(b)
      })
      this.toolOpts.append(
        bind(h('span', { class: 'opt-text' }), 'pdf.opt.draw'),
        this.colorRow(INK_COLORS, this.inkColor, (c) => (this.inkColor = c)),
        widths
      )
    } else if (this.tool === 'note') {
      this.toolOpts.hidden = false
      this.toolOpts.append(bind(h('span', { class: 'opt-text' }), 'pdf.opt.note'))
    }
  }

  // ───────────────────────── подпись ─────────────────────────
  private refreshSignMenu?: () => void

  private async openSignMenu(): Promise<void> {
    if (this.pendingSig) {
      this.setTool('select')
      return
    }
    this.hidePop()
    const render = (): HTMLElement => {
      const sigs = getSettings().signatures
      const list = h('div', { class: 'sig-list' })
      for (const s of sigs) {
        list.append(
          h(
            'div',
            { class: 'sig-item' },
            h('button', { class: 'sig-pick', onclick: () => this.startPlacing({ dataUrl: s.dataUrl, width: s.width, height: s.height }) }, h('img', { src: s.dataUrl })),
            tip(
              h('button', {
                class: 'icon-btn small',
                html: icon('trash', 14),
                onclick: async () => {
                  await patchSettings({ signatures: getSettings().signatures.filter((x) => x.id !== s.id) })
                }
              }),
              'common.delete'
            )
          )
        )
      }
      return h(
        'div',
        { class: 'sig-menu' },
        bind(h('div', { class: 'pop-title' }), 'pdf.sign.saved'),
        sigs.length ? list : bind(h('div', { class: 'muted small pad' }), 'pdf.sign.none'),
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              this.hidePop()
              const r = await drawSignature()
              if (r) this.startPlacing(r)
            }
          },
          h('span', { html: icon('pen', 16) }),
          bind(h('span'), 'pdf.sign.create')
        )
      )
    }
    const content = h('div', null, render())
    this.refreshSignMenu = () => {
      if (this.pop.hidden || !content.isConnected) return
      content.replaceChildren(render())
    }
    this.showPop(content, this.sigBtn.getBoundingClientRect(), 'below')
  }

  private startPlacing(sig: SignatureChoice): void {
    this.hidePop()
    this.tool = 'select'
    this.pendingSig = sig
    this.updateToolUi()
  }

  // ───────────────────────── всплывающие окна ─────────────────────────
  private showPop(content: HTMLElement, anchor: DOMRect, where: 'below' | 'above' = 'below'): void {
    this.hidePop()
    this.pop.replaceChildren(content)
    this.pop.hidden = false
    const root = this.root.getBoundingClientRect()
    const pr = this.pop.getBoundingClientRect()
    let x = anchor.left + anchor.width / 2 - pr.width / 2 - root.left
    let y = where === 'below' ? anchor.bottom + 8 - root.top : anchor.top - pr.height - 8 - root.top
    if (y < 4) y = anchor.bottom + 8 - root.top
    if (y + pr.height > root.height - 4) y = Math.max(4, anchor.top - pr.height - 8 - root.top)
    x = clamp(x, 6, Math.max(6, root.width - pr.width - 6))
    this.pop.style.left = `${x}px`
    this.pop.style.top = `${y}px`
    const onDown = (e: Event): void => {
      if (!this.pop.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('[data-aid]')) this.hidePop()
    }
    setTimeout(() => document.addEventListener('pointerdown', onDown, true))
    this.popCleanup = () => document.removeEventListener('pointerdown', onDown, true)
  }

  private hidePop(): void {
    this.popCleanup?.()
    this.popCleanup = null
    if (this.pop && !this.pop.hidden) {
      this.pop.hidden = true
      this.pop.replaceChildren()
    }
  }

  private selectAnnot(id: string | null, openPop = true): void {
    const prev = this.selectedId
    this.selectedId = id
    const touched = [prev, id].map((x) => this.annots.find((a) => a.id === x)?.page).filter((x): x is number => x !== undefined)
    this.refreshPages(...touched)
    if (!id) {
      this.hidePop()
      return
    }
    if (openPop) this.showAnnotPop(id)
  }

  private elForAnnot(id: string): HTMLElement | null {
    const a = this.annots.find((x) => x.id === id)
    if (!a) return null
    return this.pages[a.page]?.el.querySelector<HTMLElement>(`[data-aid="${id}"], .sel`) ?? this.pages[a.page]?.el ?? null
  }

  private annotClientRect(a: Annot): DOMRect {
    const pv = this.pages[a.page]
    const r = pv.el.getBoundingClientRect()
    const b = pv.toView(annotBounds(a))
    return new DOMRect(r.left + b[0] * pv.k, r.top + b[1] * pv.k, (b[2] - b[0]) * pv.k, (b[3] - b[1]) * pv.k)
  }

  private showAnnotPop(id: string, focusText = false): void {
    const a = this.annots.find((x) => x.id === id)
    if (!a) return
    const parts: HTMLElement[] = []
    if (a.type === 'highlight' || a.type === 'note') {
      parts.push(
        this.colorRow(HL_COLORS, a.color, (c) => {
          this.pushHistory()
          a.color = c
          this.changed(a.page)
        })
      )
      let started = false
      const ta = h('textarea', {
        class: 'pop-text',
        rows: 3,
        placeholder: t('pdf.pop.notePlaceholder'),
        value: a.text ?? '',
        oninput: () => {
          if (!started) {
            this.pushHistory()
            started = true
          }
          a.text = ta.value || undefined
          this.host.markDirty()
          this.updateHistoryUi()
        },
        onchange: () => this.changed(a.page),
        onkeydown: (e: KeyboardEvent) => {
          e.stopPropagation()
          if (e.key === 'Escape') this.hidePop()
        }
      })
      parts.push(ta)
      if (focusText) setTimeout(() => ta.focus())
    } else if (a.type === 'ink') {
      parts.push(
        this.colorRow(INK_COLORS, a.color, (c) => {
          this.pushHistory()
          a.color = c
          this.changed(a.page)
        })
      )
    } else if (a.type === 'signature') {
      parts.push(bind(h('div', { class: 'muted small pop-hint' }), 'pdf.pop.sigHint'))
    }
    parts.push(
      h(
        'div',
        { class: 'pop-actions' },
        h(
          'button',
          { class: 'btn small danger-text', onclick: () => this.deleteAnnot(a.id) },
          h('span', { html: icon('trash', 14) }),
          bind(h('span'), 'common.delete')
        )
      )
    )
    this.showPop(h('div', { class: 'pop-col' }, parts), this.annotClientRect(a), 'below')
  }

  // ───────────────────────── мышь ─────────────────────────
  private pageFromEvent(e: Event): PageView | null {
    const el = (e.target as HTMLElement | null)?.closest?.('.pdf-page') as HTMLElement | null
    if (!el) return null
    return this.pages[Number(el.dataset.page)] ?? null
  }

  private viewPoint(pv: PageView, clientX: number, clientY: number): [number, number] {
    const r = pv.el.getBoundingClientRect()
    return [(clientX - r.left) / pv.k, (clientY - r.top) / pv.k]
  }

  private downPos: { x: number; y: number } | null = null
  private ignoreNextUp = false

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return
    this.ignoreNextUp = false
    this.downPos = { x: e.clientX, y: e.clientY }
    const pv = this.pageFromEvent(e)
    const target = e.target as HTMLElement

    // рисование и размещение (слой draw перехватывает события)
    if (pv && target.closest('.pg-draw')) {
      this.ignoreNextUp = true
      if (this.pendingSig) {
        e.preventDefault()
        this.placeSignature(pv, e)
      } else if (this.tool === 'draw') {
        e.preventDefault()
        this.startDrawing(pv, e)
      } else if (this.tool === 'note') {
        e.preventDefault()
        this.placeNote(pv, e)
      }
      return
    }

    const aidEl = target.closest<HTMLElement>('[data-aid]')
    if (aidEl && !target.closest('.pdf-pop')) {
      const id = aidEl.dataset.aid!
      const a = this.annots.find((x) => x.id === id)
      if (!a) return
      e.preventDefault()
      const handle = target.closest<HTMLElement>('[data-handle]')
      this.selectAnnot(id, false)
      if ((a.type === 'signature' || a.type === 'note') && pv) this.startDrag(a, pv, e, handle?.dataset.handle === 'se')
      else this.showAnnotPop(id)
      return
    }
  }

  private onPointerUp(e: PointerEvent): void {
    const start = this.downPos
    this.downPos = null
    if (this.ignoreNextUp) {
      this.ignoreNextUp = false
      return
    }
    if (!start || e.button !== 0) return
    if ((e.target as HTMLElement).closest('.pdf-pop')) return
    const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4
    const sel = window.getSelection()
    const hasSel = !!sel && !sel.isCollapsed && !!sel.toString().trim()
    if (hasSel && (e.target as HTMLElement).closest('.pdf-scroll')) {
      this.onTextSelected(sel!)
      return
    }
    if (moved) return
    // клик: попадание по подсветке
    const pv = this.pageFromEvent(e)
    if (!pv || this.tool === 'draw' || this.tool === 'note' || this.pendingSig) return
    if ((e.target as HTMLElement).closest('[data-aid]')) return
    const [x, y] = this.viewPoint(pv, e.clientX, e.clientY)
    const hit = this.hitHighlight(pv, x, y)
    if (hit) this.selectAnnot(hit.id, true)
    else if (this.selectedId) this.selectAnnot(null)
  }

  private hitHighlight(pv: PageView, x: number, y: number): Annot | null {
    const list = this.annotsOn(pv.index).filter((a) => a.type === 'highlight')
    for (let i = list.length - 1; i >= 0; i--) {
      for (const r of list[i].rects ?? []) {
        const [x1, y1, x2, y2] = pv.toView(r)
        if (x >= x1 && x <= x2 && y >= y1 && y <= y2) return list[i]
      }
    }
    return null
  }

  private onTextSelected(sel: Selection): void {
    const range = sel.getRangeAt(0)
    const quote = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 600)
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1)
    if (!rects.length) return
    const byPage = new Map<number, Rect[]>()
    for (const r of rects) {
      const cx = r.left + r.width / 2
      const cy = r.top + r.height / 2
      const pv = this.pages.find((p) => {
        const b = p.el.getBoundingClientRect()
        return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom
      })
      if (!pv) continue
      const b = pv.el.getBoundingClientRect()
      const x1 = (r.left - b.left) / pv.k
      const y1 = (r.top - b.top) / pv.k
      const x2 = (r.right - b.left) / pv.k
      const y2 = (r.bottom - b.top) / pv.k
      const list = byPage.get(pv.index) ?? []
      list.push(pv.rectToPdf(x1, y1, x2, y2))
      byPage.set(pv.index, list)
    }
    if (!byPage.size) return
    const create = (color: string, withNote: boolean): void => {
      let last: Annot | null = null
      for (const [page, list] of byPage) {
        last = this.addAnnot({ type: 'highlight', page, color, rects: mergeRects(list), quote: page === [...byPage.keys()][0] ? quote : undefined })
      }
      sel.removeAllRanges()
      this.hidePop()
      if (last) {
        this.selectedId = last.id
        this.refreshPages(last.page)
        if (withNote) this.showAnnotPop(last.id, true)
      }
    }
    if (this.tool === 'highlight') {
      create(this.hlColor, false)
      return
    }
    const anchor = rects[rects.length - 1]
    const row = this.colorRow(HL_COLORS, this.hlColor, (c) => {
      this.hlColor = c
      create(c, false)
    })
    const content = h(
      'div',
      { class: 'sel-pop' },
      row,
      tip(
        h('button', { class: 'tb-btn icon', html: icon('note', 16), onclick: () => create(this.hlColor, true) }),
        'pdf.pop.addNote'
      ),
      tip(
        h('button', {
          class: 'tb-btn icon',
          html: icon('copy', 16),
          onclick: () => {
            void navigator.clipboard.writeText(sel.toString())
            this.hidePop()
          }
        }),
        'common.copy',
        undefined,
        'Ctrl+C'
      )
    )
    this.showPop(content, anchor, 'above')
  }

  private startDrawing(pv: PageView, e: PointerEvent): void {
    const layer = pv.drawLayer
    layer.setPointerCapture(e.pointerId)
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', `0 0 ${pv.size.w} ${pv.size.h}`)
    svg.setAttribute('preserveAspectRatio', 'none')
    svg.classList.add('ink')
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('class', 'ink-path')
    path.setAttribute('stroke', this.inkColor)
    path.setAttribute('stroke-width', String(this.inkWidth))
    svg.append(path)
    layer.append(svg)
    const pts: [number, number][] = [this.viewPoint(pv, e.clientX, e.clientY)]
    const draw = (): void => {
      path.setAttribute('d', pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ') + (pts.length === 1 ? ` L${pts[0][0] + 0.01} ${pts[0][1]}` : ''))
    }
    draw()
    const move = (ev: PointerEvent): void => {
      const events = ev.getCoalescedEvents?.() ?? [ev]
      for (const c of events) {
        const p = this.viewPoint(pv, c.clientX, c.clientY)
        const last = pts[pts.length - 1]
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.6) pts.push(p)
      }
      draw()
    }
    const up = (): void => {
      layer.removeEventListener('pointermove', move)
      layer.removeEventListener('pointerup', up)
      layer.removeEventListener('pointercancel', up)
      svg.remove()
      if (!pts.length) return
      const stroke: Pt[] = pts.map((p) => pv.toPdf(p[0], p[1]))
      const prev = [...this.annots].reverse().find((a) => a.type === 'ink' && a.page === pv.index)
      if (prev && prev.color === this.inkColor && prev.lineWidth === this.inkWidth && Date.now() - prev.created < 2500) {
        this.pushHistory()
        prev.strokes!.push(stroke)
        prev.created = Date.now()
        this.changed(pv.index)
      } else {
        this.addAnnot({ type: 'ink', page: pv.index, color: this.inkColor, strokes: [stroke], lineWidth: this.inkWidth })
      }
    }
    layer.addEventListener('pointermove', move)
    layer.addEventListener('pointerup', up)
    layer.addEventListener('pointercancel', up)
  }

  private placeNote(pv: PageView, e: PointerEvent): void {
    const [x, y] = this.viewPoint(pv, e.clientX, e.clientY)
    const rect = pv.rectToPdf(x, y, x + NOTE_SIZE, y + NOTE_SIZE)
    const a = this.addAnnot({ type: 'note', page: pv.index, color: HL_COLORS[0], rect: [rect[0], rect[1], rect[0] + NOTE_SIZE, rect[1] + NOTE_SIZE] })
    this.tool = 'select'
    this.updateToolUi()
    this.selectedId = a.id
    this.refreshPages(a.page)
    this.showAnnotPop(a.id, true)
  }

  private placeSignature(pv: PageView, e: PointerEvent): void {
    const sig = this.pendingSig
    if (!sig) return
    const [x, y] = this.viewPoint(pv, e.clientX, e.clientY)
    const w = Math.min(190, pv.size.w * 0.4)
    const hgt = (w * sig.height) / sig.width
    const rect = pv.rectToPdf(x - w / 2, y - hgt / 2, x + w / 2, y + hgt / 2)
    this.pendingSig = null
    const a = this.addAnnot({ type: 'signature', page: pv.index, color: '#111111', rect, png: sig.dataUrl })
    this.updateToolUi()
    this.selectedId = a.id
    this.refreshPages(a.page)
    this.showAnnotPop(a.id)
  }

  private startDrag(a: Annot, pv: PageView, e: PointerEvent, resize: boolean): void {
    if (!a.rect) return
    this.hidePop()
    const startRect = [...a.rect] as Rect
    const startView = pv.toView(startRect)
    const sx = e.clientX
    const sy = e.clientY
    let moved = false
    let pushed = false
    const move = (ev: PointerEvent): void => {
      const dx = (ev.clientX - sx) / pv.k
      const dy = (ev.clientY - sy) / pv.k
      if (!moved && Math.hypot(dx, dy) * pv.k < 3) return
      moved = true
      if (!pushed) {
        this.pushHistory()
        pushed = true
      }
      let [x1, y1, x2, y2] = startView
      if (resize && a.type === 'signature') {
        const ratio = (startView[2] - startView[0]) / (startView[3] - startView[1])
        const w = Math.max(24, x2 - x1 + dx)
        x2 = x1 + w
        y2 = y1 + w / ratio
      } else {
        x1 += dx
        x2 += dx
        y1 += dy
        y2 += dy
      }
      const r = pv.rectToPdf(x1, y1, x2, y2)
      a.rect = a.type === 'note' ? [r[0], r[1], r[0] + NOTE_SIZE, r[1] + NOTE_SIZE] : r
      this.renderAnnotsFor(pv)
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (moved) this.changed(pv.index)
      else this.showAnnotPop(a.id, a.type === 'note')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // ───────────────────────── поиск ─────────────────────────
  private buildSearchBar(): HTMLElement {
    this.searchInput = h('input', {
      class: 'input search-input',
      type: 'text',
      oninput: () => this.runSearch(),
      onkeydown: (e: KeyboardEvent) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          this.stepHit(e.shiftKey ? -1 : 1)
        } else if (e.key === 'Escape') this.closeSearch()
      }
    })
    bind(this.searchInput, 'pdf.search.placeholder', 'placeholder')
    this.searchCount = h('span', { class: 'search-count' })
    const caseBtn = tip(
      h('button', {
        class: 'tb-btn icon',
        textContent: 'Aa',
        onclick: () => {
          this.searchCase = !this.searchCase
          caseBtn.classList.toggle('on', this.searchCase)
          this.runSearch()
        }
      }),
      'pdf.search.case'
    )
    return h(
      'div',
      { class: 'searchbar', hidden: true },
      h('span', { html: icon('search', 16), class: 'muted' }),
      this.searchInput,
      caseBtn,
      this.searchCount,
      tip(h('button', { class: 'tb-btn icon', html: icon('up', 16), onclick: () => this.stepHit(-1) }), 'pdf.search.prev', undefined, 'Shift+Enter'),
      tip(h('button', { class: 'tb-btn icon', html: icon('down', 16), onclick: () => this.stepHit(1) }), 'pdf.search.next', undefined, 'Enter'),
      tip(h('button', { class: 'tb-btn icon', html: icon('x', 16), onclick: () => this.closeSearch() }), 'common.close', undefined, 'Esc')
    )
  }

  private openSearch(): void {
    this.searchBar.hidden = false
    const sel = window.getSelection()?.toString().trim()
    if (sel && sel.length < 80 && !sel.includes('\n')) this.searchInput.value = sel
    this.searchInput.focus()
    this.searchInput.select()
    if (this.searchInput.value) this.runSearch()
  }

  private closeSearch(): void {
    this.searchBar.hidden = true
    this.search?.cancel()
    this.hits = []
    this.hitIndex = -1
    for (const pv of this.pages) clear(pv.searchLayer)
    this.scroller.focus()
  }

  private runSearch = debounce(() => {
    if (!this.search) return
    const q = this.searchInput.value
    this.hitIndex = -1
    void this.search.search(q, this.searchCase, (hits, done) => {
      const first = this.hits.length === 0
      this.hits = hits
      if (first && hits.length && this.hitIndex < 0) this.hitIndex = this.firstHitFromCurrent()
      this.renderSearchAll()
      this.updateSearchCount(done)
      if (first && hits.length) this.scrollToHit()
    })
    if (!q.trim()) {
      this.hits = []
      this.renderSearchAll()
      this.updateSearchCount(true)
    }
  }, 200)

  private firstHitFromCurrent(): number {
    const i = this.hits.findIndex((h2) => h2.page >= this.current)
    return i < 0 ? 0 : i
  }

  private searchDone = true

  private updateSearchCount(done = this.searchDone): void {
    this.searchDone = done
    if (!this.searchCount) return
    const q = this.searchInput?.value.trim()
    if (!q) this.searchCount.textContent = ''
    else if (!this.hits.length) this.searchCount.textContent = done ? t('pdf.search.none') : t('pdf.search.searching')
    else this.searchCount.textContent = t('pdf.search.count', { n: this.hitIndex + 1, total: this.hits.length }) + (done ? '' : '…')
  }

  private stepHit(dir: 1 | -1): void {
    if (!this.hits.length) return
    this.hitIndex = (this.hitIndex + dir + this.hits.length) % this.hits.length
    this.renderSearchAll()
    this.updateSearchCount()
    this.scrollToHit()
  }

  private scrollToHit(): void {
    const hit = this.hits[this.hitIndex]
    if (!hit) return
    const pv = this.pages[hit.page]
    if (!pv?.base) {
      this.goToPage(hit.page)
      return
    }
    const view = pv.toView(hit.rects[0])
    const y = pv.top + view[1] * pv.k
    const x = pv.left + view[0] * pv.k
    const sc = this.scroller
    if (y < sc.scrollTop + 40 || y > sc.scrollTop + sc.clientHeight - 80) sc.scrollTop = y - sc.clientHeight * 0.3
    if (x < sc.scrollLeft + 20 || x > sc.scrollLeft + sc.clientWidth - 60) sc.scrollLeft = x - sc.clientWidth * 0.3
  }

  private renderSearchAll(): void {
    for (const pv of this.pages) this.renderSearchFor(pv)
  }

  private renderSearchFor(pv: PageView): void {
    if (!pv.base) return
    clear(pv.searchLayer)
    if (this.searchBar.hidden) return
    this.hits.forEach((hit, idx) => {
      if (hit.page !== pv.index) return
      for (const r of hit.rects) {
        const p = pv.pctRect(r)
        pv.searchLayer.append(h('div', { class: `sh ${idx === this.hitIndex ? 'cur' : ''}`, style: `left:${p.left};top:${p.top};width:${p.width};height:${p.height}` }))
      }
    })
  }

  // ───────────────────────── боковая панель ─────────────────────────
  private toggleSidebar(): void {
    const on = !!this.sidebar.hidden
    this.sidebar.hidden = !on
    this.root.querySelector('.pdf-toolbar .tb-btn')?.classList.toggle('on', on)
    void patchSettings({ pdfSidebar: on })
    if (on) this.renderSideBody()
  }

  private setSideTab(tab: SideTab): void {
    this.sideTab = tab
    this.sidebar.querySelectorAll('.side-tab').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.tab === tab))
    this.renderSideBody()
  }

  private renderSideBody(): void {
    if (!this.sideBody || this.sidebar.hidden) return
    if (this.sideTab === 'thumbs') {
      this.sideBody.className = 'side-body thumbs'
      this.buildThumbsIfNeeded()
    } else if (this.sideTab === 'outline') {
      this.sideBody.className = 'side-body outline'
      void this.buildOutline()
    } else {
      this.sideBody.className = 'side-body notes'
      this.buildNotes()
    }
  }

  private buildThumbsIfNeeded(): void {
    if (this.sideTab !== 'thumbs' || this.sidebar.hidden || !this.pdf) return
    if (this.thumbsBuilt && this.sideBody.firstElementChild?.classList.contains('thumb')) return
    this.thumbsBuilt = true
    this.thumbObs?.disconnect()
    this.thumbDone.clear()
    clear(this.sideBody)
    const W = 128
    this.thumbObs = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue
          const i = Number((en.target as HTMLElement).dataset.page)
          if (this.thumbDone.has(i)) continue
          this.thumbDone.add(i)
          void this.renderThumb(i, en.target as HTMLElement, W)
        }
      },
      { root: this.sideBody, rootMargin: '300px' }
    )
    this.pages.forEach((pv, i) => {
      const hgt = (pv.size.h / pv.size.w) * W
      const el = h(
        'div',
        { class: `thumb ${i === this.current ? 'cur' : ''}`, dataset: { page: String(i) }, onclick: () => this.goToPage(i) },
        h('div', { class: 'thumb-img', style: `width:${W}px;height:${hgt}px` }),
        h('div', { class: 'thumb-num' }, String(i + 1))
      )
      this.thumbObs!.observe(el)
      this.sideBody.append(el)
    })
  }

  private async renderThumb(i: number, el: HTMLElement, W: number): Promise<void> {
    try {
      const page = await this.pdf!.getPage(i + 1)
      const vp0 = page.getViewport({ scale: 1 })
      const dpr = window.devicePixelRatio || 1
      const vp = page.getViewport({ scale: (W * dpr) / vp0.width })
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(vp.width)
      canvas.height = Math.floor(vp.height)
      await page.render({ canvas, viewport: vp }).promise
      const host = el.querySelector('.thumb-img') as HTMLElement
      host.style.height = `${(vp0.height / vp0.width) * W}px`
      host.replaceChildren(canvas)
    } catch {
      /* миниатюра не критична */
    }
  }

  private markThumb(): void {
    if (this.sidebar.hidden || this.sideTab !== 'thumbs') return
    this.sideBody.querySelectorAll('.thumb.cur').forEach((n) => n.classList.remove('cur'))
    const cur = this.sideBody.querySelector<HTMLElement>(`.thumb[data-page="${this.current}"]`)
    if (cur) {
      cur.classList.add('cur')
      const r = cur.getBoundingClientRect()
      const sb = this.sideBody.getBoundingClientRect()
      if (r.top < sb.top || r.bottom > sb.bottom) cur.scrollIntoView({ block: 'center' })
    }
  }

  private async buildOutline(): Promise<void> {
    if (!this.pdf) return
    clear(this.sideBody)
    const outline = (await this.pdf.getOutline()) as OutlineNode[] | null
    this.outlineBuilt = true
    if (!outline?.length) {
      this.sideBody.append(bind(h('div', { class: 'side-empty' }), 'pdf.outline.none'))
      return
    }
    const build = (items: OutlineNode[], level: number): HTMLElement => {
      const ul = h('ul', { class: 'ol' })
      for (const it of items) {
        const li = h('li')
        const hasKids = !!it.items?.length
        const row = h(
          'div',
          { class: 'ol-row', style: `padding-left:${6 + level * 14}px` },
          hasKids
            ? h('button', {
                class: 'ol-toggle',
                html: icon('right', 12),
                onclick: (e: Event) => {
                  e.stopPropagation()
                  li.classList.toggle('open')
                }
              })
            : h('span', { class: 'ol-gap' }),
          h('span', { class: 'ol-title', onclick: () => (it.url ? void window.api.openExternal(it.url) : void this.goToDest(it.dest)) }, it.title || '—')
        )
        li.append(row)
        if (hasKids) li.append(build(it.items!, level + 1))
        ul.append(li)
      }
      return ul
    }
    const root = build(outline, 0)
    root.classList.add('root')
    this.sideBody.append(root)
  }

  private buildNotes(): void {
    clear(this.sideBody)
    if (!this.annots.length) {
      this.sideBody.append(bind(h('div', { class: 'side-empty' }), 'pdf.notes.none'))
      return
    }
    const sorted = [...this.annots].sort((a, b) => a.page - b.page)
    for (const a of sorted) {
      const kindIcon: IconName = a.type === 'highlight' ? 'highlighter' : a.type === 'note' ? 'note' : a.type === 'ink' ? 'pen' : 'signature'
      const text = a.text || a.quote || t(`pdf.kind.${a.type}`)
      this.sideBody.append(
        h(
          'div',
          {
            class: `note-row ${a.id === this.selectedId ? 'sel' : ''}`,
            onclick: () => {
              this.goToAnnot(a)
            }
          },
          h('span', { class: 'note-dot', style: `color:${a.color}`, html: icon(kindIcon, 15) }),
          h('div', { class: 'note-main' }, h('div', { class: 'note-text' }, text), h('div', { class: 'note-page muted small' }, t('pdf.page', { n: a.page + 1 })))
        )
      )
    }
  }

  private goToAnnot(a: Annot): void {
    const pv = this.pages[a.page]
    if (!pv) return
    const b = pv.toView(annotBounds(a))
    this.scroller.scrollTop = pv.top + b[1] * pv.k - this.scroller.clientHeight * 0.3
    this.selectAnnot(a.id, false)
    setTimeout(() => this.showAnnotPop(a.id), 50)
  }

  // ───────────────────────── интерфейс Editor ─────────────────────────
  handleKey(e: KeyboardEvent): boolean {
    const mod = e.ctrlKey || e.metaKey
    const el = e.target as HTMLElement | null
    const inField = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')
    if (mod && e.code === 'KeyF') {
      this.openSearch()
      return true
    }
    if (e.code === 'F3' || (mod && e.code === 'KeyG')) {
      this.stepHit(e.shiftKey ? -1 : 1)
      return true
    }
    if (e.code === 'F4') {
      this.toggleSidebar()
      return true
    }
    if (inField) return false
    if (mod && e.code === 'KeyZ' && !e.shiftKey) {
      this.undo()
      return true
    }
    if (mod && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) {
      this.redo()
      return true
    }
    if (mod && (e.code === 'Equal' || e.code === 'NumpadAdd')) {
      this.stepZoom(1)
      return true
    }
    if (mod && (e.code === 'Minus' || e.code === 'NumpadSubtract')) {
      this.stepZoom(-1)
      return true
    }
    if (mod && e.code === 'Digit0') {
      this.setZoom(CSS_UNITS)
      return true
    }
    if ((e.code === 'Delete' || e.code === 'Backspace') && this.selectedId) {
      this.deleteAnnot(this.selectedId)
      return true
    }
    if (e.code === 'Escape') {
      if (!this.searchBar.hidden) this.closeSearch()
      else if (this.pendingSig || this.tool !== 'select') this.setTool('select')
      else if (this.selectedId) this.selectAnnot(null)
      else if (!this.pop.hidden) this.hidePop()
      else return false
      return true
    }
    return false
  }

  async serialize(): Promise<Uint8Array> {
    if (!this.annots.length) return this.baseBytes
    return writeAnnots(this.baseBytes, this.annots)
  }

  onShow(): void {
    this.visible = true
    if (this.pdf) {
      this.layoutAll(this.captureAnchor(0, 0))
      this.scheduleRender()
      this.renderSideBody()
    }
  }

  onHide(): void {
    this.visible = false
    this.hidePop()
  }

  focus(): void {
    if (this.searchBar && !this.searchBar.hidden && document.activeElement === this.searchInput) return
    this.scroller?.focus({ preventScroll: true })
  }

  destroy(): void {
    this.destroyed = true
    cancelAnimationFrame(this.raf)
    this.resizeObs?.disconnect()
    this.thumbObs?.disconnect()
    this.offLang?.()
    this.offSettings?.()
    this.hidePop()
    for (const pv of this.pages) pv.destroy()
    this.pages = []
    void this.pdf?.loadingTask.destroy()
    this.pdf = null
  }
}

// Объединяет соседние прямоугольники одной строки в один
function mergeRects(list: Rect[]): Rect[] {
  const rects = list.map((r) => [...r] as Rect).sort((a, b) => b[3] - a[3] || a[0] - b[0])
  const out: Rect[] = []
  for (const r of rects) {
    const last = out[out.length - 1]
    if (last) {
      const overlapY = Math.min(last[3], r[3]) - Math.max(last[1], r[1])
      const minH = Math.min(last[3] - last[1], r[3] - r[1])
      const gap = r[0] - last[2]
      if (overlapY > minH * 0.6 && gap < 4 && gap > -(r[2] - r[0])) {
        last[0] = Math.min(last[0], r[0])
        last[1] = Math.min(last[1], r[1])
        last[2] = Math.max(last[2], r[2])
        last[3] = Math.max(last[3], r[3])
        continue
      }
    }
    out.push(r)
  }
  return out
}
