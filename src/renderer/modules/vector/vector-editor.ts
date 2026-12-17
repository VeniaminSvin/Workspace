import type { FileFilter } from '../../../shared/types'
import type { Editor, EditorHost, LoadContext } from '../../core/editor'
import { baseName, extOf, h, stripExt } from '../../core/dom'
import { icon, type IconName } from '../../core/icons'
import { bind, t } from '../../core/i18n'
import { type MenuItem, contextMenu, modal } from '../../core/modal'
import { tip } from '../../core/tip'
import { bytesToBase64 } from '../excel/ui'
import '../../locales/vector'
import '../../styles/vector.css'
import { INK, type Pt, type VDoc, type VNode, makeNode } from './model'
import { buildSvg } from './render'
import { LayersPanel, PropsPanel } from './panels'
import { Stage, type Tool } from './stage'
import { hasClipboard, VState } from './state'
import { parseDoc, serializeDoc } from './svgio'

type ExportFmt = 'svg' | 'png' | 'jpg' | 'pdf'

const TOOLS: { tool: Tool; icon: IconName; key: string; shortcut: string; code: string }[] = [
  { tool: 'select', icon: 'pointer', key: 'select', shortcut: 'V', code: 'KeyV' },
  { tool: 'hand', icon: 'hand', key: 'hand', shortcut: 'H', code: 'KeyH' },
  { tool: 'frame', icon: 'frame', key: 'frame', shortcut: 'F', code: 'KeyF' },
  { tool: 'rect', icon: 'square', key: 'rect', shortcut: 'R', code: 'KeyR' },
  { tool: 'ellipse', icon: 'circle', key: 'ellipse', shortcut: 'O', code: 'KeyO' },
  { tool: 'line', icon: 'slash', key: 'line', shortcut: 'L', code: 'KeyL' },
  { tool: 'pen', icon: 'penTool', key: 'pen', shortcut: 'P', code: 'KeyP' },
  { tool: 'text', icon: 'type', key: 'text', shortcut: 'T', code: 'KeyT' }
]

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml'
}

const MAX_CANVAS = 16000

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const im = new Image()
    im.onload = () => resolve(im)
    im.onerror = () => reject(new Error('image'))
    im.src = src
  })
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

export class VectorEditor implements Editor {
  readonly kind = 'vector' as const
  readonly defaultExt = 'svg'
  readonly root = h('div', { class: 'vec-editor' })
  private host!: EditorHost
  private state = new VState()
  private stage!: Stage
  private layers!: LayersPanel
  private props!: PropsPanel
  private toolBtns = new Map<Tool, HTMLButtonElement>()
  private undoBtn!: HTMLButtonElement
  private redoBtn!: HTMLButtonElement
  private groupBtn!: HTMLButtonElement
  private ungroupBtn!: HTMLButtonElement
  private zoomLabel!: HTMLButtonElement
  private offState?: () => void
  private ro?: ResizeObserver
  private path: string | null = null
  private shown = false
  private needFit = true
  private lastCopied = ''

  saveFilters(): FileFilter[] {
    return [{ name: 'SVG', extensions: ['svg'] }]
  }

  init(host: EditorHost): void {
    this.host = host
    const st = this.state
    const empty = h(
      'div',
      { class: 'vec-empty', hidden: true },
      h('div', { class: 'vec-empty-icon', html: icon('vector', 40) }),
      bind(h('div', { class: 'vec-empty-title' }), 'vec.empty.title'),
      bind(h('div', { class: 'vec-empty-text' }), 'vec.empty.text')
    )
    this.stage = new Stage(
      st,
      {
        onTool: (tool) => this.syncTools(tool),
        onView: () => this.syncZoom(),
        onContext: (e) => this.showContext(e.clientX, e.clientY),
        onChange: () => this.syncButtons()
      },
      empty
    )
    const panelHost = {
      changed: () => this.stage.requestRender(),
      context: (x: number, y: number) => this.showContext(x, y)
    }
    this.layers = new LayersPanel(st, panelHost)
    this.props = new PropsPanel(st, panelHost)
    this.root.append(
      this.buildToolbar(),
      h('div', { class: 'vec-body' }, h('aside', { class: 'vec-side left' }, this.layers.root), this.stage.root, h('aside', { class: 'vec-side right' }, this.props.root))
    )
    this.offState = st.on((e) => {
      if (e === 'commit') this.host.markDirty()
      this.syncButtons()
    })
    this.ro = new ResizeObserver(() => this.root.classList.toggle('narrow', this.root.clientWidth > 0 && this.root.clientWidth < 860))
    this.ro.observe(this.root)
    this.syncTools(this.stage.tool)
    this.syncButtons()
  }

  // ───────────── панель инструментов ─────────────
  private btn(ic: IconName, nameKey: string, descKey: string | undefined, shortcut: string | undefined, onclick: () => void): HTMLButtonElement {
    const b = h('button', { class: 'tb-btn icon', html: icon(ic, 18), onclick, onmousedown: (e: Event) => e.preventDefault() }) as HTMLButtonElement
    return tip(b, nameKey, descKey, shortcut)
  }

  private buildToolbar(): HTMLElement {
    const bar = h('div', { class: 'toolbar vec-toolbar' })
    for (const d of TOOLS) {
      const b = this.btn(d.icon, `vec.tool.${d.key}`, `vec.tool.${d.key}.d`, d.shortcut, () => this.stage.setTool(d.tool))
      this.toolBtns.set(d.tool, b)
      bar.append(b)
      if (d.tool === 'hand' || d.tool === 'text') bar.append(h('div', { class: 'tb-sep' }))
    }
    bar.append(this.btn('image', 'vec.image', 'vec.image.d', undefined, () => void this.insertImage()))
    bar.append(h('div', { class: 'tb-sep' }))
    this.undoBtn = this.btn('undo', 'vec.undo', undefined, 'Ctrl+Z', () => this.undo())
    this.redoBtn = this.btn('redo', 'vec.redo', undefined, 'Ctrl+Y', () => this.redo())
    this.groupBtn = this.btn('group', 'vec.group', 'vec.group.d', 'Ctrl+G', () => this.group())
    this.ungroupBtn = this.btn('ungroup', 'vec.ungroup', undefined, 'Ctrl+Shift+G', () => this.ungroup())
    const arrange = this.btn('layers', 'vec.arrange', 'vec.arrange.d', undefined, () => {
      const r = arrange.getBoundingClientRect()
      contextMenu(r.left, r.bottom + 4, this.arrangeItems())
    })
    bar.append(this.undoBtn, this.redoBtn, h('div', { class: 'tb-sep' }), this.groupBtn, this.ungroupBtn, arrange)
    bar.append(h('div', { class: 'tb-spacer' }))
    const zoomOut = this.btn('zoomOut', 'vec.zoomOut', undefined, 'Ctrl+−', () => this.stage.zoomCenter(1 / 1.25))
    const zoomIn = this.btn('zoomIn', 'vec.zoomIn', undefined, 'Ctrl+=', () => this.stage.zoomCenter(1.25))
    this.zoomLabel = h('button', { class: 'tb-btn vec-zoom', onclick: () => this.zoomMenu() }, '100%') as HTMLButtonElement
    tip(this.zoomLabel, 'vec.zoom', 'vec.zoom.d')
    bar.append(zoomOut, this.zoomLabel, zoomIn, h('div', { class: 'tb-sep' }))
    const exp = h('button', { class: 'tb-btn', onclick: () => void this.exportDialog() }, h('span', { html: icon('download', 16) }), bind(h('span'), 'vec.export'))
    tip(exp, 'vec.export', 'vec.export.d', 'Ctrl+Shift+E')
    bar.append(exp)
    this.host.attachToolbar(bar)
    return bar
  }

  private syncTools(tool: Tool): void {
    for (const [k, b] of this.toolBtns) b.classList.toggle('on', k === tool)
  }

  private syncZoom(): void {
    if (this.zoomLabel) this.zoomLabel.textContent = `${Math.round(this.stage.view.s * 100)}%`
  }

  private syncButtons(): void {
    const st = this.state
    this.undoBtn.disabled = !st.canUndo
    this.redoBtn.disabled = !st.canRedo
    const tops = st.topSel()
    this.groupBtn.disabled = tops.length < 1
    this.ungroupBtn.disabled = !tops.some((id) => st.node(id)?.type === 'group')
  }

  private zoomMenu(): void {
    const r = this.zoomLabel.getBoundingClientRect()
    const z = (s: number) => () => this.stage.zoomTo(s)
    contextMenu(r.left, r.bottom + 4, [
      { label: t('vec.zoomFit'), icon: 'maximize', action: () => this.stage.fit() },
      { label: t('vec.zoomSel'), action: () => this.stage.fitSelection(), disabled: !this.state.sel.length },
      { separator: true },
      { label: '50%', action: z(0.5) },
      { label: '100%', action: z(1) },
      { label: '200%', action: z(2) },
      { label: '400%', action: z(4) }
    ])
  }

  // ───────────── действия ─────────────
  private undo(): void {
    this.stage.cancelTransient()
    this.state.undo()
  }
  private redo(): void {
    this.stage.cancelTransient()
    this.state.redo()
  }

  private group(): void {
    const st = this.state
    const id = st.group()
    if (id) {
      st.setSel([id])
      st.commit()
    }
  }

  private ungroup(): void {
    this.state.ungroup()
    this.state.commit()
  }

  private deleteSel(): void {
    const st = this.state
    const ids = st.topSel().filter((id) => !st.node(id)?.locked)
    if (!ids.length) return
    st.remove(ids)
    st.commit()
  }

  private duplicate(): void {
    if (!this.state.sel.length) return
    this.state.duplicate()
    this.state.commit()
  }

  private arrange(kind: 'front' | 'back' | 'forward' | 'backward'): void {
    this.state.arrange(kind)
    this.state.commit()
  }

  private arrangeItems(): MenuItem[] {
    const none = !this.state.sel.length
    return [
      { label: t('vec.toFront'), icon: 'toFront', action: () => this.arrange('front'), disabled: none },
      { label: t('vec.forward'), icon: 'forward', action: () => this.arrange('forward'), disabled: none },
      { label: t('vec.backward'), icon: 'backward', action: () => this.arrange('backward'), disabled: none },
      { label: t('vec.toBack'), icon: 'toBack', action: () => this.arrange('back'), disabled: none }
    ]
  }

  private showContext(x: number, y: number): void {
    const st = this.state
    const none = !st.sel.length
    const items: MenuItem[] = [
      { label: t('vec.cut'), icon: 'scissors', action: () => this.cut(), disabled: none },
      { label: t('vec.copy'), icon: 'copy', action: () => this.copy(), disabled: none },
      { label: t('vec.paste'), icon: 'clipboard', action: () => void this.paste() },
      { label: t('vec.duplicate'), action: () => this.duplicate(), disabled: none },
      { label: t('vec.delete'), icon: 'trash', action: () => this.deleteSel(), disabled: none, danger: true },
      { separator: true },
      { label: t('vec.group'), icon: 'group', action: () => this.group(), disabled: none },
      { label: t('vec.ungroup'), icon: 'ungroup', action: () => this.ungroup(), disabled: !st.topSel().some((id) => st.node(id)?.type === 'group') },
      { separator: true },
      ...this.arrangeItems(),
      { separator: true },
      { label: t('vec.exportSel'), icon: 'download', action: () => void this.exportDialog(), disabled: none }
    ]
    contextMenu(x, y, items)
  }

  // ───────────── буфер обмена ─────────────
  private copy(): boolean {
    const st = this.state
    if (!st.copy()) return false
    this.lastCopied = buildSvg(st.doc, { ids: st.topSel(), idx: st.idx }).svg
    void window.api.writeClipboard({ text: this.lastCopied }).catch(() => undefined)
    return true
  }

  private cut(): void {
    if (this.copy()) this.deleteSel()
  }

  private async paste(): Promise<void> {
    const st = this.state
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((x) => x.startsWith('image/'))
        if (type) {
          await this.addImageUrl(await blobToDataUrl(await item.getType(type)), t('vec.name.image'))
          return
        }
      }
    } catch {
      // нет доступа к буферу — пробуем текст
    }
    let text = ''
    try {
      text = (await window.api.readClipboard()).text
    } catch {
      text = ''
    }
    const internal = hasClipboard() && (!text.trim() || text === this.lastCopied)
    if (internal) {
      st.paste()
      st.commit()
      return
    }
    if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(text)) {
      try {
        this.importDoc(parseDoc(text))
        return
      } catch {
        // не SVG — вставим как текст
      }
    }
    if (text.trim()) {
      const c = this.stage.viewCenter()
      const n = st.add(makeNode('text', { text, x: c.x, y: c.y, fill: INK }))
      st.setSel([n.id])
      st.commit()
      return
    }
    if (hasClipboard()) {
      st.paste()
      st.commit()
    }
  }

  /** Добавляет чужой документ в текущий, центрируя его в поле зрения */
  private importDoc(doc: VDoc): void {
    const st = this.state
    if (!doc.nodes.length) return
    const remap = (n: VNode): void => {
      if (n.type === 'image' && n.href && doc.assets[n.href]) n.href = st.addAsset(doc.assets[n.href])
      n.children?.forEach(remap)
    }
    const probe = buildSvg(doc).box
    const c = this.stage.viewCenter()
    const ids: string[] = []
    for (const n of doc.nodes) {
      remap(n)
      n.x += c.x - (probe.x + probe.w / 2)
      n.y += c.y - (probe.y + probe.h / 2)
      st.add(n)
      ids.push(n.id)
    }
    st.setSel(ids)
    st.commit()
  }

  // ───────────── изображения ─────────────
  private async insertImage(): Promise<void> {
    const [path] = await window.api.openDialog({
      filters: [{ name: t('vec.images'), extensions: Object.keys(IMAGE_MIME) }]
    })
    if (!path) return
    try {
      const bytes = await window.api.readFile(path)
      const mime = IMAGE_MIME[extOf(path)] ?? 'image/png'
      await this.addImageUrl(`data:${mime};base64,${bytesToBase64(bytes)}`, stripExt(baseName(path)))
    } catch {
      this.host.toast(t('vec.imageError'), 'error')
    }
  }

  private async addImageUrl(dataUrl: string, name: string): Promise<void> {
    const st = this.state
    let im: HTMLImageElement
    try {
      im = await loadImage(dataUrl)
    } catch {
      this.host.toast(t('vec.imageError'), 'error')
      return
    }
    let w = im.naturalWidth || 200
    let hh = im.naturalHeight || 200
    const k = Math.min(1, 600 / Math.max(w, hh))
    w *= k
    hh *= k
    const c: Pt = this.stage.viewCenter()
    const key = st.addAsset(dataUrl)
    const node = st.add(makeNode('image', { name, href: key, x: c.x - w / 2, y: c.y - hh / 2, w, h: hh }))
    st.setSel([node.id])
    st.commit()
    this.stage.setTool('select')
  }

  // ───────────── экспорт ─────────────
  private async exportDialog(): Promise<void> {
    const st = this.state
    if (st.empty()) {
      this.host.toast(t('vec.exportEmpty'), 'info')
      return
    }
    const hasSel = st.sel.length > 0
    let fmt = 'png' as ExportFmt
    let scale = 2
    let scope: 'all' | 'sel' = hasSel ? 'sel' : 'all'
    let transparent = true

    const info = h('div', { class: 'vec-export-info' })
    const seg = <T extends string>(value: T, opts: { value: T; label: string }[], onChange: (v: T) => void): HTMLElement => {
      const root = h('div', { class: 'seg' })
      for (const o of opts) {
        const b = h('button', {
          class: `seg-btn ${o.value === value ? 'on' : ''}`,
          onclick: () => {
            root.querySelectorAll('.seg-btn').forEach((x) => x.classList.remove('on'))
            b.classList.add('on')
            onChange(o.value)
            update()
          }
        }, o.label)
        root.append(b)
      }
      return root
    }
    const row = (label: string, ctl: HTMLElement): HTMLElement => h('div', { class: 'vec-export-row' }, h('label', null, label), ctl)
    const scaleRow = row(
      t('vec.exportScale'),
      seg<string>('2', [1, 2, 3, 4].map((n) => ({ value: String(n), label: `${n}×` })), (v) => (scale = Number(v)))
    )
    const bgRow = row(
      t('vec.exportBg'),
      seg<string>('t', [
        { value: 't', label: t('vec.transparent') },
        { value: 'w', label: t('vec.white') }
      ], (v) => (transparent = v === 't'))
    )
    const scopeRow = row(
      t('vec.exportScope'),
      seg<string>(scope, [
        { value: 'all', label: t('vec.scopeAll') },
        { value: 'sel', label: t('vec.scopeSel') }
      ], (v) => (scope = v as 'all' | 'sel'))
    )
    scopeRow.hidden = !hasSel
    const ids = (): string[] | null => (scope === 'sel' && hasSel ? st.topSel() : null)
    function update(): void {
      scaleRow.hidden = fmt === 'svg' || fmt === 'pdf'
      bgRow.hidden = fmt !== 'png'
      const s = fmt === 'svg' || fmt === 'pdf' ? 1 : scale
      const b = buildSvg(st.doc, { ids: ids(), idx: st.idx }).box
      info.textContent = `${Math.round(Math.max(1, b.w) * s)} × ${Math.round(Math.max(1, b.h) * s)} px`
    }
    const fmtRow = row(
      t('vec.exportFormat'),
      seg<ExportFmt>(fmt, [
        { value: 'png', label: 'PNG' },
        { value: 'jpg', label: 'JPG' },
        { value: 'svg', label: 'SVG' },
        { value: 'pdf', label: 'PDF' }
      ], (v) => (fmt = v))
    )
    update()
    const m = modal({
      title: t('vec.export'),
      width: 420,
      body: h('div', { class: 'vec-export' }, fmtRow, scopeRow, scaleRow, bgRow, info),
      buttons: [
        { key: 'cancel', label: t('common.cancel') },
        { key: 'ok', label: t('vec.exportDo'), primary: true }
      ]
    })
    if ((await m.result) !== 'ok') return
    await this.doExport(fmt, scale, ids(), fmt === 'jpg' || (fmt === 'png' && !transparent))
  }

  private async doExport(fmt: ExportFmt, scale: number, ids: string[] | null, opaque: boolean): Promise<void> {
    const base = this.path ? stripExt(baseName(this.path)) : t('vec.defaultName')
    const dest = await window.api.saveDialog({
      defaultPath: `${base}.${fmt}`,
      filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }]
    })
    if (!dest) return
    try {
      await window.api.writeFile(dest, await this.renderExport(fmt, scale, ids, opaque))
      this.host.toast(t('vec.exported', { name: baseName(dest) }), 'success')
    } catch (err) {
      this.host.toast(`${t('vec.exportError')}: ${(err as Error).message}`, 'error')
    }
  }

  async renderExport(fmt: ExportFmt, scale: number, ids: string[] | null, opaque: boolean): Promise<string | Uint8Array> {
    const st = this.state
    if (fmt === 'svg') {
      const { svg } = buildSvg(st.doc, { ids, idx: st.idx })
      return `<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`
    }
    if (fmt === 'pdf') {
      const { svg, box } = buildSvg(st.doc, { ids, idx: st.idx })
      const w = Math.max(1, Math.round(box.w))
      const hh = Math.max(1, Math.round(box.h))
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>@page{size:${w}px ${hh}px;margin:0}html,body{margin:0;padding:0}svg{display:block}</style></head><body>${svg}</body></html>`
      return window.api.printToPdf(html, {})
    }
    const probe = buildSvg(st.doc, { ids, idx: st.idx }).box
    const k = Math.min(scale, MAX_CANVAS / Math.max(1, probe.w, probe.h))
    const { svg, box } = buildSvg(st.doc, { ids, idx: st.idx, scale: k, bg: opaque ? '#ffffff' : null })
    const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(box.w * k))
    canvas.height = Math.max(1, Math.round(box.h * k))
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, fmt === 'jpg' ? 'image/jpeg' : 'image/png', 0.92))
    if (!blob) throw new Error('canvas')
    return new Uint8Array(await blob.arrayBuffer())
  }

  // ───────────── загрузка и сохранение ─────────────
  async load(data: Uint8Array | null, ctx: LoadContext): Promise<void> {
    this.path = ctx.path
    const doc = data ? parseDoc(new TextDecoder('utf-8').decode(data)) : { nodes: [], assets: {} }
    this.state.load(doc)
    this.needFit = true
    if (this.shown) this.fitNow()
  }

  async serialize(path?: string): Promise<string> {
    if (path) this.path = path
    return serializeDoc(this.state.doc)
  }

  private fitNow(): void {
    if (!this.stage.root.clientWidth) return
    this.stage.fit()
    this.needFit = false
  }

  onShow(): void {
    this.shown = true
    if (this.needFit) this.fitNow()
    this.stage.requestRender()
    this.syncZoom()
  }

  onHide(): void {
    this.shown = false
  }

  onLangChange(): void {
    this.layers.retitle()
    this.props.rebuild()
    this.syncZoom()
  }

  // ───────────── клавиши ─────────────
  handleKey(e: KeyboardEvent): boolean {
    const target = e.target instanceof Element ? e.target : null
    if (target?.closest('input,textarea,select,[contenteditable="true"]')) return false
    if (this.stage.textEditing) return false
    const st = this.state
    const stage = this.stage
    const mod = e.ctrlKey || e.metaKey
    const code = e.code

    if (!mod && !e.altKey) {
      if (code === 'Space') return stage.keyDown(e)
      if (!e.shiftKey) {
        const tool = TOOLS.find((d) => d.code === code)
        if (tool) {
          stage.setTool(tool.tool)
          return true
        }
      }
      if (code === 'Escape') return stage.cancel()
      if (code === 'Delete' || code === 'Backspace') {
        if (stage.editing && stage.deleteAnchor()) return true
        this.deleteSel()
        return true
      }
      if (code === 'Enter' || code === 'NumpadEnter') {
        if (stage.penActive) {
          stage.finishPen()
          return true
        }
        const one = st.sel.length === 1 ? st.node(st.sel[0]) : undefined
        if (one?.type === 'path') stage.enterPathEdit(one.id)
        else if (one?.type === 'text') stage.beginTextEdit(one.id, false)
        else return false
        return true
      }
      const step = e.shiftKey ? 10 : 1
      if (code === 'ArrowLeft') return this.nudge(-step, 0)
      if (code === 'ArrowRight') return this.nudge(step, 0)
      if (code === 'ArrowUp') return this.nudge(0, -step)
      if (code === 'ArrowDown') return this.nudge(0, step)
      if (e.shiftKey && (code === 'Digit0' || code === 'Numpad0')) {
        stage.zoomTo(1)
        return true
      }
      return false
    }

    if (!mod || e.altKey) return false
    const shift = e.shiftKey
    switch (code) {
      case 'KeyZ':
        shift ? this.redo() : this.undo()
        return true
      case 'KeyY':
        this.redo()
        return true
      case 'KeyA':
        st.selectAll()
        return true
      case 'KeyC':
        this.copy()
        return true
      case 'KeyX':
        this.cut()
        return true
      case 'KeyV':
        void this.paste()
        return true
      case 'KeyD':
        this.duplicate()
        return true
      case 'KeyG':
        shift ? this.ungroup() : this.group()
        return true
      case 'KeyE':
        if (!shift) return false
        void this.exportDialog()
        return true
      case 'BracketRight':
        this.arrange(shift ? 'front' : 'forward')
        return true
      case 'BracketLeft':
        this.arrange(shift ? 'back' : 'backward')
        return true
      case 'Digit0':
      case 'Numpad0':
        stage.fit()
        return true
      case 'Equal':
      case 'NumpadAdd':
        stage.zoomCenter(1.25)
        return true
      case 'Minus':
      case 'NumpadSubtract':
        stage.zoomCenter(1 / 1.25)
        return true
    }
    return false
  }

  private nudge(dx: number, dy: number): boolean {
    if (!this.state.sel.length) return false
    this.stage.nudge(dx, dy)
    return true
  }

  focus(): void {
    this.stage.svg.focus({ preventScroll: true })
  }

  destroy(): void {
    this.offState?.()
    this.ro?.disconnect()
    this.layers.destroy()
    this.props.destroy()
    this.stage.destroy()
  }
}
