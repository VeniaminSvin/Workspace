import { Editor as TipEditor } from '@tiptap/core'
import type { FileFilter } from '../../../shared/types'
import type { Editor, EditorHost, LoadContext } from '../../core/editor'
import { h, baseName, stripExt, debounce, clamp } from '../../core/dom'
import { icon } from '../../core/icons'
import { t, bind, onLangChange } from '../../core/i18n'
import { tip } from '../../core/tip'
import { contextMenu, toast, type MenuItem } from '../../core/modal'
import '../../styles/word.css'
import '../../locales/word'
import { buildExtensions } from './extensions'
import { Ribbon } from './ribbon'
import { DocxReader, type PMJson } from './docx-import'
import { exportDocx } from './docx-export'
import { buildPrintHtml, pdfOptions } from './print'
import { applySpacers, paginate, paginationKey, sameSpacers } from './ext/pagination'
import { searchKey } from './ext/search'
import type { TocStorage } from './ext/toc'
import { footnoteDialog, headerFooterDialog, linkDialog, pageSetupDialog } from './dialogs'
import { MM_PX, defaultPageSetup, pageDims, type PageSetup } from './model'
import type { SpellChecker } from './spell'

const GAP = 24
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg']
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' }

function bytesToBase64(bytes: Uint8Array): string {
  let s = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return btoa(s)
}

export class WordEditor implements Editor {
  readonly kind = 'word' as const
  readonly defaultExt = 'docx'
  readonly root = h('div', { class: 'word-editor' })
  editor!: TipEditor
  setup: PageSetup = defaultPageSetup()
  spellOn = false

  private host!: EditorHost
  private path: string | null = null
  private ribbon!: Ribbon
  private notice!: HTMLElement
  private findBar!: HTMLElement
  private findInput!: HTMLInputElement
  private replaceInput!: HTMLInputElement
  private replaceRow!: HTMLElement
  private findCount!: HTMLElement
  private caseBtn!: HTMLButtonElement
  private wordBtn!: HTMLButtonElement
  private scroll!: HTMLElement
  private stage!: HTMLElement
  private zoomEl!: HTMLElement
  private paper!: HTMLElement
  private pagesEl!: HTMLElement
  private contentEl!: HTMLElement
  private statusText!: HTMLElement
  private zoomRange!: HTMLInputElement
  private zoomVal!: HTMLElement
  private zoom = 1
  private userZoom = false
  private pageCount = 1
  private headingPages: number[] = []
  private pagTimer = 0
  private pageKey = ''
  private ro?: ResizeObserver
  private offLang?: () => void
  private spell?: SpellChecker
  private findCaseSensitive = false
  private findWhole = false

  saveFilters(): FileFilter[] {
    return [{ name: 'Word', extensions: ['docx'] }]
  }

  // ───────────── построение интерфейса ─────────────

  init(host: EditorHost): void {
    this.host = host
    this.ribbon = new Ribbon(this, host)
    this.notice = h('div', { class: 'w-notice', hidden: true })
    this.findBar = this.buildFind()
    this.contentEl = h('div', { class: 'w-content' })
    this.pagesEl = h('div', { class: 'w-pages' })
    this.paper = h('div', { class: 'w-paper' }, this.pagesEl, this.contentEl)
    this.zoomEl = h('div', { class: 'w-zoom' }, this.paper)
    this.stage = h('div', { class: 'w-stage' }, this.zoomEl)
    this.scroll = h('div', { class: 'w-scroll' }, this.stage)

    this.statusText = h('span')
    this.zoomRange = h('input', { type: 'range', min: '50', max: '250', step: '5', value: '100' })
    this.zoomVal = h('span', { class: 'zoom-val' }, '100%')
    this.zoomRange.addEventListener('input', () => this.setZoom(parseInt(this.zoomRange.value, 10) / 100))
    const zoomOut = h('button', { class: 'icon-btn small', html: icon('zoomOut', 15), onclick: () => this.setZoom(this.zoom - 0.1) })
    const zoomIn = h('button', { class: 'icon-btn small', html: icon('zoomIn', 15), onclick: () => this.setZoom(this.zoom + 0.1) })
    tip(zoomOut, 'word.zoomOut')
    tip(zoomIn, 'word.zoomIn')
    const status = h('div', { class: 'w-status' }, this.statusText, h('div', { class: 'grow' }), zoomOut, this.zoomRange, zoomIn, this.zoomVal)

    this.root.append(this.ribbon.el, this.notice, this.findBar, this.scroll, status)

    this.scroll.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey) return
        e.preventDefault()
        this.setZoom(this.zoom + (e.deltaY < 0 ? 0.1 : -0.1))
      },
      { passive: false }
    )
    this.scroll.addEventListener('mousedown', (e) => {
      if (e.target === this.scroll || e.target === this.stage) {
        e.preventDefault()
        this.editor?.chain().focus('end').run()
      }
    })
    this.ro = new ResizeObserver(() => {
      if (!this.userZoom) this.fitZoom()
      this.schedulePagination(50)
    })
    this.ro.observe(this.scroll)
    this.offLang = onLangChange(() => {
      this.applyLabels()
      this.updateStatus()
    })
    this.applyLabels()
  }

  private applyLabels(): void {
    this.root.style.setProperty('--pb-label', JSON.stringify(t('word.pageBreakLabel')))
    if (this.editor) (this.editor.storage.toc as TocStorage).title = t('word.tocTitle')
    this.editor && (this.editor.storage.toc as TocStorage).refresh()
  }

  private buildFind(): HTMLElement {
    const mk = (cls: string, ph: string): HTMLInputElement => h('input', { class: `input ${cls}`, type: 'text', placeholder: ph }) as HTMLInputElement
    this.findInput = mk('find', t('word.find.placeholder'))
    bind(this.findInput, 'word.find.placeholder', 'placeholder')
    this.replaceInput = mk('repl', t('word.find.replacePlaceholder'))
    bind(this.replaceInput, 'word.find.replacePlaceholder', 'placeholder')
    this.findCount = h('span', { class: 'count' })
    const toggle = (labelKey: string, text: string, on: () => void): HTMLButtonElement => {
      const b = h('button', { class: 'tb-btn', onclick: on }, text)
      tip(b, labelKey)
      return b
    }
    this.caseBtn = toggle('word.find.case', 'Aa', () => {
      this.findCaseSensitive = !this.findCaseSensitive
      this.caseBtn.classList.toggle('on', this.findCaseSensitive)
      this.runFind()
    })
    this.wordBtn = toggle('word.find.whole', 'ab|', () => {
      this.findWhole = !this.findWhole
      this.wordBtn.classList.toggle('on', this.findWhole)
      this.runFind()
    })
    const prev = h('button', { class: 'icon-btn small', html: icon('up', 16), onclick: () => this.editor.commands.searchNext(-1) })
    const next = h('button', { class: 'icon-btn small', html: icon('down', 16), onclick: () => this.editor.commands.searchNext(1) })
    tip(prev, 'word.find.prev', undefined, 'Shift+Enter')
    tip(next, 'word.find.next', undefined, 'Enter')
    const close = h('button', { class: 'icon-btn small', html: icon('x', 16), onclick: () => this.closeFind() })
    tip(close, 'common.close', undefined, 'Esc')
    const replace = bind(h('button', { class: 'btn', onclick: () => this.editor.commands.replaceCurrent(this.replaceInput.value) }), 'word.find.replace')
    const replaceAll = bind(h('button', { class: 'btn', onclick: () => this.editor.commands.replaceAllMatches(this.replaceInput.value) }), 'word.find.replaceAll')
    this.replaceRow = h('div', { style: 'display:flex;gap:6px;align-items:center', hidden: true }, this.replaceInput, replace, replaceAll)

    this.findInput.addEventListener('input', () => this.runFind())
    this.findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        this.editor.commands.searchNext(e.shiftKey ? -1 : 1)
      } else if (e.key === 'Escape') this.closeFind()
    })
    this.replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        this.editor.commands.replaceCurrent(this.replaceInput.value)
      } else if (e.key === 'Escape') this.closeFind()
    })
    return h('div', { class: 'w-find', hidden: true }, this.findInput, prev, next, this.findCount, this.caseBtn, this.wordBtn, this.replaceRow, h('div', { class: 'tb-spacer' }), close)
  }

  // ───────────── документ ─────────────

  async load(data: Uint8Array | null, ctx: LoadContext): Promise<void> {
    this.path = ctx.path
    let content: PMJson = { type: 'doc', content: [{ type: 'paragraph' }] }
    let warnings: string[] = []
    if (data && data.length) {
      const res = await new DocxReader().read(data)
      content = res.doc
      this.setup = res.setup
      warnings = res.warnings
    }
    this.mountEditor(content)
    this.layout()
    this.showWarnings(warnings)
    this.fitZoom()
    this.schedulePagination(30)
    if (document.fonts) void document.fonts.ready.then(() => this.schedulePagination(30))
  }

  private mountEditor(content: PMJson): void {
    this.editor?.destroy()
    this.contentEl.replaceChildren()
    this.editor = new TipEditor({
      element: this.contentEl,
      extensions: buildExtensions(),
      content,
      editorProps: {
        attributes: { class: 'ws-doc', spellcheck: 'false' },
        handleClick: (_view, _pos, event) => {
          const el = event.target as HTMLElement
          const a = el.closest?.('a[href]') as HTMLAnchorElement | null
          if (a && (event.ctrlKey || event.metaKey)) {
            void window.api.openExternal(a.getAttribute('href') ?? '')
            return true
          }
          const fn = el.closest?.('sup.fn-ref')
          if (fn) {
            void this.editFootnoteAt(fn as HTMLElement)
            return true
          }
          const item = el.closest?.('.fn-item') as HTMLElement | null
          if (item) {
            void this.editFootnoteByIndex(parseInt(item.dataset.fnIndex ?? '0', 10))
            return true
          }
          return false
        },
        handlePaste: (_view, event) => this.takeImages(event.clipboardData?.files),
        handleDrop: (_view, event) => this.takeImages((event as DragEvent).dataTransfer?.files, true),
        handleDOMEvents: {
          contextmenu: (_view, event) => {
            event.preventDefault()
            void this.contextMenu(event as MouseEvent)
            return true
          }
        }
      },
      onUpdate: () => {
        this.host.markDirty()
        this.schedulePagination()
        this.updateStatus()
        this.refreshTocSoon()
      },
      onTransaction: () => {
        this.ribbon.update()
        if (!this.findBar.hidden) this.updateFindCount()
      },
      onSelectionUpdate: () => this.updateStatus()
    })
    ;(this.editor.storage.toc as TocStorage).title = t('word.tocTitle')
    this.contentEl.addEventListener('load', () => this.schedulePagination(60), true)
    this.ribbon.update()
    this.updateStatus()
    if (this.spellOn) void this.spell?.attach(this.editor)
  }

  private refreshTocSoon = debounce(() => (this.editor?.storage.toc as TocStorage | undefined)?.refresh(), 250)

  private showWarnings(keys: string[]): void {
    if (!keys.length) {
      this.notice.hidden = true
      return
    }
    const names = keys.map((k) => t(`word.warn.${k}`)).join(', ')
    this.notice.replaceChildren(
      h('span', { html: icon('alert', 16), style: 'display:flex;color:var(--k-pdf)' }),
      h('span', { class: 'grow' }, t('word.warn.text', { items: names })),
      h('button', { class: 'btn', onclick: () => (this.notice.hidden = true) }, t('word.warn.ok'))
    )
    this.notice.hidden = false
  }

  async serialize(): Promise<Uint8Array> {
    return exportDocx(this.editor.getJSON() as PMJson, {
      setup: this.setup,
      title: this.path ? stripExt(baseName(this.path)) : '',
      headingPages: this.headingPages,
      tocTitle: t('word.tocTitle')
    })
  }

  // ───────────── разметка страницы ─────────────

  patchSetup(patch: Partial<PageSetup>): void {
    this.setup = { ...this.setup, ...patch }
    this.host.markDirty()
    this.layout()
    this.schedulePagination(20)
    this.ribbon.update()
  }

  async openPageSetup(): Promise<void> {
    const r = await pageSetupDialog(this.setup)
    if (r) this.patchSetup(r)
  }

  async openHeaderFooter(): Promise<void> {
    const r = await headerFooterDialog(this.setup)
    if (r) this.patchSetup(r)
  }

  private layout(): void {
    const { w } = pageDims(this.setup)
    const m = this.setup.margins
    this.paper.style.width = `${w * MM_PX}px`
    this.contentEl.style.padding = `${m.top * MM_PX}px ${m.right * MM_PX}px 0 ${m.left * MM_PX}px`
    this.pageKey = ''
    this.renderPages(this.pageCount)
  }

  private visible(): boolean {
    return this.root.clientWidth > 0 && this.root.clientHeight > 0
  }

  private schedulePagination(delay = 90): void {
    window.clearTimeout(this.pagTimer)
    this.pagTimer = window.setTimeout(() => this.runPagination(0), delay)
  }

  private runPagination(pass: number): void {
    if (!this.editor || this.editor.isDestroyed || !this.visible()) return
    const { h: ph } = pageDims(this.setup)
    const m = this.setup.margins
    const cfg = { contentH: (ph - m.top - m.bottom) * MM_PX, extra: (m.top + m.bottom) * MM_PX + GAP }
    let res: ReturnType<typeof paginate>
    try {
      res = paginate(this.editor.view, cfg)
    } catch (err) {
      console.error('pagination failed', err)
      return
    }
    const prev = paginationKey.getState(this.editor.state)?.spacers ?? []
    const same = sameSpacers(prev, res.spacers)
    this.headingPages = res.headingPages
    this.renderPages(res.pages)
    if (!same) {
      applySpacers(this.editor.view, res.spacers)
      if (pass < 5) {
        requestAnimationFrame(() => this.runPagination(pass + 1))
        return
      }
    }
    const toc = this.editor.storage.toc as TocStorage
    toc.pages = res.headingPages
    toc.refresh()
    this.updateStatus()
  }

  private renderPages(count: number): void {
    const { w, h: ph } = pageDims(this.setup)
    const s = this.setup
    const key = JSON.stringify([count, w, ph, s.margins, s.header, s.footer])
    if (key === this.pageKey) return
    this.pageKey = key
    this.pageCount = count
    const W = w * MM_PX
    const H = ph * MM_PX
    const top = s.margins.top * MM_PX
    const bottom = s.margins.bottom * MM_PX
    const side = `padding:0 ${s.margins.right * MM_PX}px 0 ${s.margins.left * MM_PX}px`
    const fill = (text: string, page: number): string => text.replace(/\{pages\}/g, String(count)).replace(/\{page\}/g, String(page))
    const hfRow = (hf: PageSetup['header'], page: number, style: string): HTMLElement =>
      h('div', { class: 'w-hf', style: `${style};${side}` }, h('span', null, fill(hf.left, page)), h('span', null, fill(hf.center, page)), h('span', null, fill(hf.right, page)))
    const pages: HTMLElement[] = []
    for (let i = 0; i < count; i++) {
      pages.push(h('div', { class: 'w-page', style: `top:${i * (H + GAP)}px;width:${W}px;height:${H}px` }, hfRow(s.header, i + 1, `top:0;height:${top}px`), hfRow(s.footer, i + 1, `bottom:0;height:${bottom}px`)))
    }
    this.pagesEl.replaceChildren(...pages)
    this.paper.style.minHeight = `${count * H + (count - 1) * GAP + 1}px`
  }

  private fitZoom(): void {
    if (!this.scroll) return
    const { w } = pageDims(this.setup)
    const avail = this.scroll.clientWidth - 72
    if (avail <= 0) return
    this.applyZoom(clamp(avail / (w * MM_PX), 0.5, 1))
  }

  setZoom(z: number): void {
    this.userZoom = true
    this.applyZoom(clamp(Math.round(z * 100) / 100, 0.5, 2.5))
    this.schedulePagination(30)
  }

  private applyZoom(z: number): void {
    this.zoom = z
    this.zoomEl.style.zoom = String(z)
    this.zoomRange.value = String(Math.round(z * 100))
    this.zoomVal.textContent = `${Math.round(z * 100)}%`
  }

  // ───────────── статус ─────────────

  private updateStatus = debounce(() => {
    if (!this.editor || this.editor.isDestroyed) return
    const text = this.editor.state.doc.textBetween(0, this.editor.state.doc.content.size, ' ', ' ')
    const words = (text.match(/\S+/g) ?? []).length
    const sel = this.editor.state.selection
    let page = 1
    try {
      const c = this.editor.view.coordsAtPos(sel.head)
      const pr = this.paper.getBoundingClientRect()
      const z = this.zoomEl.offsetWidth ? this.zoomEl.getBoundingClientRect().width / this.zoomEl.offsetWidth : 1
      const { h: ph } = pageDims(this.setup)
      page = clamp(Math.floor((c.top - pr.top) / z / (ph * MM_PX + GAP)) + 1, 1, this.pageCount)
    } catch {
      /* ignore */
    }
    const parts = [t('word.status.page', { page, pages: this.pageCount }), t('word.status.words', { n: words }), t('word.status.chars', { n: text.replace(/\s/g, '').length })]
    if (!sel.empty) {
      const selText = this.editor.state.doc.textBetween(sel.from, sel.to, ' ', ' ')
      parts.push(t('word.status.selected', { n: (selText.match(/\S+/g) ?? []).length }))
    }
    this.statusText.textContent = parts.join('  ·  ')
  }, 120)

  // ───────────── поиск ─────────────

  openFind(replace: boolean): void {
    this.findBar.hidden = false
    this.replaceRow.hidden = !replace
    const sel = this.editor.state.selection
    if (!sel.empty && sel.to - sel.from < 80) this.findInput.value = this.editor.state.doc.textBetween(sel.from, sel.to, ' ')
    this.findInput.focus()
    this.findInput.select()
    this.runFind()
  }

  private closeFind(): void {
    this.findBar.hidden = true
    this.editor.commands.clearSearch()
    this.editor.commands.focus()
  }

  private updateFindCount(): void {
    const s = searchKey.getState(this.editor.state)
    this.findCount.textContent = !this.findInput.value ? '' : s && s.matches.length ? t('word.find.count', { i: s.current + 1, n: s.matches.length }) : t('word.find.none')
  }

  private runFind(): void {
    if (!this.editor) return
    this.editor.commands.setSearch({ term: this.findInput.value, caseSensitive: this.findCaseSensitive, wholeWord: this.findWhole })
    this.updateFindCount()
    const s = searchKey.getState(this.editor.state)
    if (s && s.current >= 0 && s.matches.length) {
      const m = s.matches[s.current]
      const dom = this.editor.view.domAtPos(m.from)
      const el = dom.node.nodeType === 1 ? (dom.node as HTMLElement) : dom.node.parentElement
      el?.scrollIntoView({ block: 'center' })
    }
  }

  // ───────────── вставки ─────────────

  async insertImage(): Promise<void> {
    const files = await window.api.openDialog({ filters: [{ name: t('word.images'), extensions: IMAGE_EXTS }] })
    if (!files.length) return
    const ext = files[0].split('.').pop()?.toLowerCase() ?? 'png'
    const bytes = await window.api.readFile(files[0])
    await this.placeImage(`data:${MIME[ext] ?? 'image/png'};base64,${bytesToBase64(bytes)}`)
  }

  private async placeImage(src: string): Promise<void> {
    const img = new Image()
    img.src = src
    try {
      await img.decode()
    } catch {
      toast(t('word.image.error'), 'error')
      return
    }
    const { w } = pageDims(this.setup)
    const maxW = (w - this.setup.margins.left - this.setup.margins.right) * MM_PX
    const nw = img.naturalWidth || 300
    const nh = img.naturalHeight || 200
    const width = Math.min(nw, Math.round(maxW))
    const height = Math.round((nh * width) / nw)
    this.editor.chain().focus().setImage({ src, width, height } as never).run()
  }

  private takeImages(files: FileList | null | undefined, _drop = false): boolean {
    if (!files || !files.length) return false
    const imgs = Array.from(files).filter((f) => f.type.startsWith('image/'))
    if (!imgs.length) return false
    for (const f of imgs) {
      const reader = new FileReader()
      reader.onload = () => void this.placeImage(String(reader.result))
      reader.readAsDataURL(f)
    }
    return true
  }

  async editLink(): Promise<void> {
    const ed = this.editor
    const href = (ed.getAttributes('link').href as string | undefined) ?? ''
    const r = await linkDialog(href)
    ed.commands.focus()
    if (!r) return
    if (r === 'remove') {
      ed.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }
    if (ed.state.selection.empty && !ed.isActive('link')) {
      ed.chain().focus().insertContent({ type: 'text', text: r.href, marks: [{ type: 'link', attrs: { href: r.href } }] }).run()
    } else ed.chain().focus().extendMarkRange('link').setLink({ href: r.href }).run()
  }

  async addFootnote(): Promise<void> {
    const text = await footnoteDialog('', false)
    this.editor.commands.focus()
    if (text === null || text === 'delete') return
    this.editor.chain().focus().insertFootnote(text).run()
  }

  private async editFootnoteAt(el: HTMLElement): Promise<void> {
    const pos = this.editor.view.posAtDOM(el, 0)
    await this.editFootnote(pos)
  }

  private async editFootnoteByIndex(i: number): Promise<void> {
    let n = -1
    let found = -1
    this.editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'footnote' && ++n === i) found = pos
      return found < 0
    })
    if (found >= 0) await this.editFootnote(found)
  }

  private async editFootnote(pos: number): Promise<void> {
    const node = this.editor.state.doc.nodeAt(pos)
    if (!node || node.type.name !== 'footnote') return
    const r = await footnoteDialog(String(node.attrs.text ?? ''), true)
    if (r === null) return
    const tr = this.editor.state.tr
    if (r === 'delete') tr.delete(pos, pos + node.nodeSize)
    else tr.setNodeMarkup(pos, undefined, { text: r })
    this.editor.view.dispatch(tr)
  }

  // ───────────── контекстное меню ─────────────

  private async contextMenu(e: MouseEvent): Promise<void> {
    const ed = this.editor
    const target = e.target as HTMLElement
    const items: MenuItem[] = []
    const link = target.closest?.('a[href]') as HTMLAnchorElement | null
    const miss = target.closest?.('.misspelled') as HTMLElement | null
    const x = e.clientX
    const y = e.clientY
    if (miss && this.spell) {
      const pos = ed.view.posAtDOM(miss, 0)
      const word = miss.textContent ?? ''
      const sugg = (await this.spell.suggest(word)).slice(0, 5)
      for (const s of sugg) {
        items.push({ label: s, action: () => ed.chain().focus().insertContentAt({ from: pos, to: pos + word.length }, s).run() })
      }
      if (!sugg.length) items.push({ label: t('word.spell.none'), disabled: true })
      items.push({ label: t('word.spell.add'), action: () => void this.spell?.addWord(word) }, { separator: true })
    }
    items.push(
      { icon: 'copy', label: t('word.ctx.copy'), disabled: ed.state.selection.empty, action: () => document.execCommand('copy') },
      { label: t('word.ctx.cut'), disabled: ed.state.selection.empty, action: () => document.execCommand('cut') },
      { label: t('word.ctx.paste'), action: () => void this.pasteFromClipboard() }
    )
    if (link) {
      items.push(
        { separator: true },
        { icon: 'external', label: t('word.ctx.openLink'), action: () => void window.api.openExternal(link.getAttribute('href') ?? '') },
        { icon: 'link', label: t('word.ctx.editLink'), action: () => void this.editLink() }
      )
    }
    contextMenu(x, y, items)
  }

  private async pasteFromClipboard(): Promise<void> {
    try {
      const items = await navigator.clipboard.read()
      for (const it of items) {
        const img = it.types.find((x) => x.startsWith('image/'))
        if (img) {
          const blob = await it.getType(img)
          const reader = new FileReader()
          reader.onload = () => void this.placeImage(String(reader.result))
          reader.readAsDataURL(blob)
          return
        }
        if (it.types.includes('text/html')) {
          const html = await (await it.getType('text/html')).text()
          this.editor.chain().focus().insertContent(html).run()
          return
        }
        if (it.types.includes('text/plain')) {
          this.editor.chain().focus().insertContent(await (await it.getType('text/plain')).text()).run()
          return
        }
      }
    } catch {
      document.execCommand('paste')
    }
  }

  // ───────────── правописание ─────────────

  async toggleSpell(): Promise<void> {
    if (!this.spell) this.spell = (await import('./spell')).spellChecker
    this.spellOn = !this.spellOn
    this.ribbon.update()
    if (this.spellOn) {
      toast(t('word.spell.loading'))
      try {
        await this.spell.attach(this.editor)
      } catch (err) {
        this.spellOn = false
        toast(String((err as Error).message ?? err), 'error')
      }
    } else this.spell.detach(this.editor)
    this.ribbon.update()
  }

  // ───────────── экспорт ─────────────

  private docName(): string {
    return this.path ? stripExt(baseName(this.path)) : t('word.untitled')
  }

  private printHtml(): string {
    return buildPrintHtml(this.editor, this.setup, { headingPages: this.headingPages, tocTitle: t('word.tocTitle'), title: this.docName() })
  }

  async exportPdf(): Promise<void> {
    const out = await window.api.saveDialog({ defaultPath: `${this.docName()}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (!out) return
    try {
      const pdf = await window.api.printToPdf(this.printHtml(), pdfOptions(this.setup))
      await window.api.writeFile(out, pdf)
      toast(t('word.export.done', { name: baseName(out) }), 'success')
    } catch (err) {
      toast(t('word.export.fail', { msg: String((err as Error).message ?? err) }), 'error')
    }
  }

  async print(): Promise<void> {
    try {
      await window.api.printHtml(this.printHtml())
    } catch (err) {
      toast(t('word.export.fail', { msg: String((err as Error).message ?? err) }), 'error')
    }
  }

  async exportAs(kind: 'html' | 'txt'): Promise<void> {
    const out = await window.api.saveDialog({ defaultPath: `${this.docName()}.${kind}`, filters: [{ name: kind.toUpperCase(), extensions: [kind] }] })
    if (!out) return
    const data = kind === 'html' ? this.printHtml() : this.editor.getText({ blockSeparator: '\n' })
    await window.api.writeFile(out, data)
    toast(t('word.export.done', { name: baseName(out) }), 'success')
  }

  // ───────────── интеграция с оболочкой ─────────────

  onShow(): void {
    this.schedulePagination(20)
    if (!this.userZoom) this.fitZoom()
    this.editor?.commands.focus(null, { scrollIntoView: false })
  }

  onThemeChange(): void {
    this.ribbon.update()
  }

  onLangChange(): void {
    this.ribbon.update()
  }

  handleKey(e: KeyboardEvent): boolean {
    if (!this.editor) return false
    const ctrl = e.ctrlKey || e.metaKey
    if (e.key === 'Escape' && !this.findBar.hidden) {
      this.closeFind()
      return true
    }
    if (!ctrl) return false
    switch (e.code) {
      case 'KeyF':
        this.openFind(false)
        return true
      case 'KeyH':
        this.openFind(true)
        return true
      case 'KeyK':
        void this.editLink()
        return true
      case 'KeyP':
        void this.print()
        return true
      case 'Enter':
        this.editor.chain().focus().insertPageBreak().run()
        return true
      case 'KeyL':
      case 'KeyE':
      case 'KeyR':
      case 'KeyJ': {
        if (e.shiftKey || e.altKey) return false
        const a = { KeyL: 'left', KeyE: 'center', KeyR: 'right', KeyJ: 'justify' }[e.code]
        this.editor.chain().focus().setTextAlign(a).run()
        return true
      }
      case 'Digit0':
      case 'Digit1':
      case 'Digit2':
      case 'Digit3':
      case 'Digit4':
        if (e.altKey) {
          const n = parseInt(e.code.slice(5), 10)
          if (n === 0) this.editor.chain().focus().setParagraph().run()
          else this.editor.chain().focus().setHeading({ level: n as 1 | 2 | 3 | 4 }).run()
          return true
        }
        return false
      case 'Equal':
      case 'NumpadAdd':
        this.setZoom(this.zoom + 0.1)
        return true
      case 'Minus':
      case 'NumpadSubtract':
        this.setZoom(this.zoom - 0.1)
        return true
    }
    return false
  }

  focus(): void {
    this.editor?.commands.focus()
  }

  destroy(): void {
    window.clearTimeout(this.pagTimer)
    this.ro?.disconnect()
    this.offLang?.()
    this.ribbon?.destroy()
    this.spell?.detach(this.editor)
    this.editor?.destroy()
  }
}
