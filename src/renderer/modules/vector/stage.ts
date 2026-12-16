import { clamp } from '../../core/dom'
import { type Anchor, type Box, type Mat, type Pt, type VNode, IDENT, apply, applyVec, boxCorners, cloneNode, deg, inv, isAncestor, layoutText, makeNode, nearestOnSub, normalizePath, norm360, ptInBox, resizeAround, splitSegment, topLevelIds, unionBox, worldBox, worldMat } from './model'
import { docOrder, renderNode, svgEl } from './render'
import type { VState } from './state'

export type Tool = 'select' | 'frame' | 'rect' | 'ellipse' | 'line' | 'pen' | 'text' | 'hand'

export interface StageHost {
  onTool(tool: Tool): void
  onView(): void
  onContext(e: MouseEvent): void
  onChange(): void
}

const HANDLES: Record<string, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5]
}

interface Cand {
  v: number
  box: Box
}

type Drag =
  | { k: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { k: 'move'; p0: Pt; items: { id: string; x: number; y: number; im: Mat }[]; b0: Box; xs: Cand[]; ys: Cand[]; moved: boolean }
  | { k: 'resize'; id: string; hf: [number, number]; snap: VNode; im: Mat; w0: number; h0: number }
  | { k: 'resizeMulti'; hf: [number, number]; b0: Box; items: { id: string; snap: VNode; b: Box }[] }
  | { k: 'rotate'; id: string; c: Pt; a0: number; rot0: number }
  | { k: 'marquee'; p0: Pt; p1: Pt; add: boolean; base: string[] }
  | { k: 'pending'; id: string; p0: Pt; sx: number; sy: number }
  | { k: 'create'; tool: Tool; p0: Pt; node: VNode | null; parentId: string | null; pinv: Mat; sx: number; sy: number }
  | { k: 'anchor'; id: string; sub: number; i: number; start: Pt; im: Mat; orig: Anchor; moved: boolean }
  | { k: 'handle'; id: string; sub: number; i: number; which: 'hi' | 'ho'; im: Mat }
  | { k: 'penAnchor'; i: number }

interface PenState {
  pts: Anchor[]
  cursor: Pt | null
}

const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y)

export class Stage {
  readonly root: HTMLElement
  readonly svg: SVGSVGElement
  private vp: SVGGElement
  private content: SVGGElement
  private overlay: SVGGElement
  private empty: HTMLElement
  tool: Tool = 'select'
  view = { s: 1, x: 0, y: 0 }
  private drag: Drag | null = null
  private hover: string | null = null
  private entered: string | null = null
  private pen: PenState | null = null
  private edit: { id: string; sub: number; sel: number | null } | null = null
  private textEdit: { id: string; ta: HTMLTextAreaElement; created: boolean } | null = null
  private guides: { x?: number; y?: number; box: Box }[] = []
  private space = false
  private raf = 0
  private off: (() => void)[] = []
  private ro: ResizeObserver
  private lastSize = { w: 0, h: 0 }

  constructor(
    private state: VState,
    private host: StageHost,
    emptyText: HTMLElement
  ) {
    this.content = svgEl('g')
    this.vp = svgEl('g', {}, this.content)
    this.overlay = svgEl('g', { class: 'vec-ov' })
    this.svg = svgEl('svg', { class: 'vec-svg', tabindex: '-1' }, this.vp, this.overlay)
    this.empty = emptyText
    this.root = document.createElement('div')
    this.root.className = 'vec-stage'
    this.root.append(this.svg, this.empty)
    this.off.push(this.state.on((e) => (e === 'doc' || e === 'sel' ? this.requestRender() : undefined)))
    this.bindEvents()
    this.ro = new ResizeObserver(() => {
      const r = this.svg.getBoundingClientRect()
      if (Math.abs(r.width - this.lastSize.w) > 1 || Math.abs(r.height - this.lastSize.h) > 1) {
        this.lastSize = { w: r.width, h: r.height }
        this.requestRender()
      }
    })
    this.ro.observe(this.root)
  }

  destroy(): void {
    this.ro.disconnect()
    this.off.forEach((f) => f())
    cancelAnimationFrame(this.raf)
    window.removeEventListener('keyup', this.onKeyUp)
  }

  // ───────────── координаты и вид ─────────────
  private rect(): DOMRect {
    return this.svg.getBoundingClientRect()
  }
  toWorld(cx: number, cy: number): Pt {
    const r = this.rect()
    return { x: (cx - r.left - this.view.x) / this.view.s, y: (cy - r.top - this.view.y) / this.view.s }
  }
  toScreen(p: Pt): Pt {
    return { x: p.x * this.view.s + this.view.x, y: p.y * this.view.s + this.view.y }
  }
  viewCenter(): Pt {
    const r = this.rect()
    return this.toWorld(r.left + r.width / 2, r.top + r.height / 2)
  }

  setTool(tool: Tool): void {
    if (tool !== 'pen') this.finishPen()
    if (this.textEdit) {
      this.textEdit.created = false
      this.endTextEdit()
    }
    if (tool !== 'select') this.edit = null
    this.tool = tool
    this.host.onTool(tool)
    this.updateCursor()
    this.requestRender()
  }

  private updateCursor(): void {
    const c = this.space || this.tool === 'hand' ? (this.drag?.k === 'pan' ? 'grabbing' : 'grab') : this.tool === 'select' ? 'default' : this.tool === 'text' ? 'text' : 'crosshair'
    this.svg.style.cursor = c
  }

  zoomAt(cx: number, cy: number, factor: number): void {
    const r = this.rect()
    const s = clamp(this.view.s * factor, 0.02, 64)
    const k = s / this.view.s
    const px = cx - r.left
    const py = cy - r.top
    this.view = { s, x: px - (px - this.view.x) * k, y: py - (py - this.view.y) * k }
    this.afterView()
  }
  zoomCenter(factor: number): void {
    const r = this.rect()
    this.zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor)
  }
  zoomTo(s: number): void {
    const r = this.rect()
    this.zoomAt(r.left + r.width / 2, r.top + r.height / 2, s / this.view.s)
  }
  fit(box?: Box | null): void {
    const b = box ?? this.state.contentBox()
    const r = this.rect()
    if (!r.width || !r.height) return
    if (!b || (b.w < 1 && b.h < 1)) {
      this.view = { s: 1, x: r.width / 2 - (b ? b.x : 0), y: r.height / 2 - (b ? b.y : 0) }
    } else {
      const pad = 60
      const s = clamp(Math.min((r.width - pad * 2) / Math.max(b.w, 1), (r.height - pad * 2) / Math.max(b.h, 1)), 0.02, 4)
      this.view = { s, x: r.width / 2 - (b.x + b.w / 2) * s, y: r.height / 2 - (b.y + b.h / 2) * s }
    }
    this.afterView()
  }
  fitSelection(): void {
    const b = this.state.selBox()
    if (b) this.fit(b)
  }
  private afterView(): void {
    this.requestRender()
    this.host.onView()
  }

  // ───────────── отрисовка ─────────────
  requestRender(): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      this.renderNow()
    })
  }

  renderNow(): void {
    const { s, x, y } = this.view
    this.vp.setAttribute('transform', `translate(${x} ${y}) scale(${s})`)
    const frag = document.createDocumentFragment()
    const opts = { assets: this.state.doc.assets, editor: true, scale: s, hideText: this.textEdit?.id ?? null }
    for (const n of this.state.doc.nodes) {
      const e = renderNode(n, opts)
      if (e) frag.appendChild(e)
    }
    this.content.replaceChildren(frag)
    this.empty.hidden = !this.state.empty() || !!this.drag || !!this.pen || !!this.textEdit
    this.drawOverlay()
    this.positionTextEdit()
  }

  private poly(pts: Pt[], cls: string): SVGElement {
    return svgEl('polygon', { points: pts.map((p) => `${p.x},${p.y}`).join(' '), class: cls })
  }

  private selFrame(): { c: Pt[]; single: VNode | null; box: Box | null } | null {
    const tops = this.state.topSel()
    if (!tops.length) return null
    if (tops.length === 1) {
      const n = this.state.node(tops[0])!
      return { c: this.state.corners(tops[0]).map((p) => this.toScreen(p)), single: n, box: null }
    }
    const b = unionBox(tops.map((id) => this.state.boxOf(id)))!
    return { c: boxCorners(b).map((p) => this.toScreen(p)), single: null, box: b }
  }

  private cursorFor(from: Pt, to: Pt): string {
    const k = ((Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4)) % 8) + 8) % 8
    return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][k]
  }

  private drawOverlay(): void {
    const o = this.overlay
    const out: SVGElement[] = []
    const st = this.state
    const sel = new Set(st.sel)
    if (this.tool === 'select' && this.hover && !sel.has(this.hover) && !this.drag && st.node(this.hover)) {
      out.push(this.poly(st.corners(this.hover).map((p) => this.toScreen(p)), 'vec-hover'))
    }
    for (const id of st.sel) {
      const n = st.node(id)
      if (!n) continue
      out.push(this.poly(st.corners(id).map((p) => this.toScreen(p)), 'vec-sel'))
    }
    const sf = this.selFrame()
    if (sf && this.tool === 'select' && !this.edit && !this.textEdit && !this.pen) {
      const [c0, c1, c2, c3] = sf.c
      const at = (fx: number, fy: number): Pt => ({ x: c0.x + (c1.x - c0.x) * fx + (c3.x - c0.x) * fy, y: c0.y + (c1.y - c0.y) * fx + (c3.y - c0.y) * fy })
      const locked = sf.single?.locked
      if (sf.box) out.push(this.poly(sf.c, 'vec-sel-box'))
      if (!locked) {
        const center = at(0.5, 0.5)
        const canRotate = !!sf.single && sf.single.type !== 'frame'
        if (canRotate) {
          for (const k of ['nw', 'ne', 'se', 'sw']) {
            const [fx, fy] = HANDLES[k]
            const p = at(fx, fy)
            const d = Math.hypot(p.x - center.x, p.y - center.y) || 1
            const rp = { x: p.x + ((p.x - center.x) / d) * 12, y: p.y + ((p.y - center.y) / d) * 12 }
            out.push(svgEl('circle', { cx: rp.x, cy: rp.y, r: 11, class: 'vec-rot', 'data-h': 'rot' }))
          }
        }
        const w = Math.hypot(c1.x - c0.x, c1.y - c0.y)
        const h = Math.hypot(c3.x - c0.x, c3.y - c0.y)
        for (const [k, [fx, fy]] of Object.entries(HANDLES)) {
          if (fx === 0.5 && w < 28) continue
          if (fy === 0.5 && h < 28) continue
          const p = at(fx, fy)
          const el = svgEl('rect', { x: p.x - 4.5, y: p.y - 4.5, width: 9, height: 9, class: 'vec-handle', 'data-h': k })
          el.style.cursor = this.cursorFor(center, p)
          out.push(el)
        }
      }
      const b = sf.single ? { w: sf.single.w, h: sf.single.h } : { w: sf.box!.w, h: sf.box!.h }
      const bottom = Math.max(c0.y, c1.y, c2.y, c3.y)
      const cx = (c0.x + c1.x + c2.x + c3.x) / 4
      const label = `${Math.round(b.w)} × ${Math.round(b.h)}`
      const tw = label.length * 6.4 + 14
      out.push(
        svgEl('g', { class: 'vec-pill' }, svgEl('rect', { x: cx - tw / 2, y: bottom + 12, width: tw, height: 19, rx: 4 }), (() => {
          const t = svgEl('text', { x: cx, y: bottom + 25.5, 'text-anchor': 'middle' })
          t.textContent = label
          return t
        })())
      )
    }
    if (this.edit) this.drawEdit(out)
    if (this.pen) this.drawPen(out)
    for (const g of this.guides) {
      if (g.x !== undefined) {
        const a = this.toScreen({ x: g.x, y: g.box.y })
        const b = this.toScreen({ x: g.x, y: g.box.y + g.box.h })
        out.push(svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'vec-guide' }))
      }
      if (g.y !== undefined) {
        const a = this.toScreen({ x: g.box.x, y: g.y })
        const b = this.toScreen({ x: g.box.x + g.box.w, y: g.y })
        out.push(svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'vec-guide' }))
      }
    }
    if (this.drag?.k === 'marquee') {
      const a = this.toScreen(this.drag.p0)
      const b = this.toScreen(this.drag.p1)
      out.push(svgEl('rect', { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y), class: 'vec-marquee' }))
    }
    o.replaceChildren(...out)
  }

  private drawEdit(out: SVGElement[]): void {
    const e = this.edit!
    const n = this.state.node(e.id)
    if (!n || n.type !== 'path') return
    const m = worldMat(this.state.idx, e.id)
    const S = (p: Pt): Pt => this.toScreen(apply(m, p))
    n.sub?.forEach((sub, si) => {
      sub.pts.forEach((a, i) => {
        const p = S(a)
        const selected = e.sub === si && e.sel === i
        if (selected) {
          for (const w of ['hi', 'ho'] as const) {
            const hv = a[w]
            if (!hv) continue
            const hp = S({ x: a.x + hv.x, y: a.y + hv.y })
            out.push(svgEl('line', { x1: p.x, y1: p.y, x2: hp.x, y2: hp.y, class: 'vec-hline' }))
            out.push(svgEl('circle', { cx: hp.x, cy: hp.y, r: 4.5, class: 'vec-hdot', [`data-${w}`]: `${si}:${i}` }))
          }
        }
        out.push(svgEl('rect', { x: p.x - 4.5, y: p.y - 4.5, width: 9, height: 9, class: `vec-anchor ${selected ? 'on' : ''}`, 'data-a': `${si}:${i}` }))
      })
    })
  }

  private penD(pts: Anchor[], cursor: Pt | null, closed = false): string {
    const S = (p: Pt): Pt => this.toScreen(p)
    let d = ''
    pts.forEach((a, i) => {
      const p = S(a)
      if (i === 0) d += `M${p.x} ${p.y}`
      else {
        const prev = pts[i - 1]
        const c1 = prev.ho ? S({ x: prev.x + prev.ho.x, y: prev.y + prev.ho.y }) : S(prev)
        const c2 = a.hi ? S({ x: a.x + a.hi.x, y: a.y + a.hi.y }) : p
        d += `C${c1.x} ${c1.y} ${c2.x} ${c2.y} ${p.x} ${p.y}`
      }
    })
    if (cursor && pts.length) {
      const last = pts[pts.length - 1]
      const c1 = last.ho ? S({ x: last.x + last.ho.x, y: last.y + last.ho.y }) : S(last)
      const q = S(cursor)
      d += `C${c1.x} ${c1.y} ${q.x} ${q.y} ${q.x} ${q.y}`
    }
    if (closed) d += 'Z'
    return d
  }

  private drawPen(out: SVGElement[]): void {
    const p = this.pen!
    if (!p.pts.length) return
    out.push(svgEl('path', { d: this.penD(p.pts, p.cursor), class: 'vec-pen' }))
    p.pts.forEach((a, i) => {
      const s = this.toScreen(a)
      out.push(svgEl('rect', { x: s.x - 4, y: s.y - 4, width: 8, height: 8, class: `vec-anchor ${i === 0 && p.pts.length > 2 && p.cursor && dist(this.toScreen(p.cursor), s) < 9 ? 'on' : ''}` }))
    })
  }

  // ───────────── события ─────────────
  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space' && this.space) {
      this.space = false
      this.updateCursor()
    }
  }

  private bindEvents(): void {
    const svg = this.svg
    svg.addEventListener('pointerdown', (e) => this.onDown(e))
    svg.addEventListener('pointermove', (e) => this.onMove(e))
    svg.addEventListener('pointerup', (e) => this.onUp(e))
    svg.addEventListener('pointercancel', (e) => this.onUp(e))
    svg.addEventListener('dblclick', (e) => this.onDblClick(e))
    svg.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      if (this.tool !== 'select') return
      const id = this.hitNode(e.target as Element, false)
      if (id && !this.state.sel.includes(id)) this.state.setSel([id])
      this.host.onContext(e)
    })
    svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        if (e.ctrlKey || e.metaKey) this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0022))
        else {
          const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX
          const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY
          this.view = { ...this.view, x: this.view.x - dx, y: this.view.y - dy }
          this.afterView()
        }
      },
      { passive: false }
    )
    svg.addEventListener('pointerleave', () => {
      if (this.hover) {
        this.hover = null
        this.requestRender()
      }
    })
    window.addEventListener('keyup', this.onKeyUp)
  }

  /** Узел, выбираемый кликом по элементу: поднимаемся до группы верхнего уровня (или до входа в группу) */
  private hitNode(target: Element | null, deep: boolean): string | null {
    const el = target?.closest?.('[data-id]') as SVGElement | null
    const found = el?.getAttribute('data-id') ?? null
    if (!found) return null
    if (deep) return found
    const idx = this.state.idx
    let id: string = found
    for (;;) {
      const p: VNode | null | undefined = idx.get(id)?.parent
      if (!p || p.type !== 'group' || p.id === this.entered) break
      id = p.id
    }
    return id
  }

  private frameAt(p: Pt, exclude: Set<string> = new Set()): string | null {
    const idx = this.state.idx
    const order = docOrder(this.state.doc)
    for (let i = order.length - 1; i >= 0; i--) {
      const f = idx.get(order[i])
      if (!f || f.node.type !== 'frame' || !f.node.visible || f.node.locked || exclude.has(f.node.id)) continue
      let hidden = false
      let a = f.parent
      while (a) {
        if (!a.visible || a.locked || exclude.has(a.id)) hidden = true
        a = idx.get(a.id)?.parent ?? null
      }
      if (hidden) continue
      if (ptInBox(apply(inv(worldMat(idx, f.node.id)), p), { x: 0, y: 0, w: f.node.w, h: f.node.h })) return f.node.id
    }
    return null
  }

  private onDown(e: PointerEvent): void {
    if (this.textEdit) this.endTextEdit()
    this.svg.focus({ preventScroll: true })
    const p = this.toWorld(e.clientX, e.clientY)
    if (e.button === 1 || this.tool === 'hand' || (this.space && e.button === 0)) {
      this.drag = { k: 'pan', sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y }
      this.svg.setPointerCapture(e.pointerId)
      this.updateCursor()
      e.preventDefault()
      return
    }
    if (e.button !== 0) return
    this.svg.setPointerCapture(e.pointerId)
    switch (this.tool) {
      case 'select':
        this.selectDown(e, p)
        break
      case 'frame':
      case 'rect':
      case 'ellipse':
      case 'line':
      case 'text': {
        const parentId = this.frameAt(p)
        const pinv = parentId ? inv(worldMat(this.state.idx, parentId)) : IDENT
        this.drag = { k: 'create', tool: this.tool, p0: p, node: null, parentId, pinv, sx: e.clientX, sy: e.clientY }
        break
      }
      case 'pen':
        this.penDown(e, p)
        break
    }
  }

  private selectDown(e: PointerEvent, p: Pt): void {
    const st = this.state
    const tgt = e.target as Element
    const hEl = tgt.closest('[data-h]') as SVGElement | null
    if (hEl) return this.startHandle(hEl.getAttribute('data-h')!, p)
    if (this.edit) {
      const aEl = tgt.closest('[data-a]')
      const hiEl = tgt.closest('[data-hi]')
      const hoEl = tgt.closest('[data-ho]')
      const n = st.node(this.edit.id)
      if (n && (aEl || hiEl || hoEl)) {
        const idx = st.idx
        const im = inv(worldMat(idx, n.id))
        if (aEl) {
          const [si, i] = aEl.getAttribute('data-a')!.split(':').map(Number)
          this.edit = { id: n.id, sub: si, sel: i }
          const orig = n.sub![si].pts[i]
          this.drag = { k: 'anchor', id: n.id, sub: si, i, start: p, im, orig: JSON.parse(JSON.stringify(orig)), moved: false }
        } else {
          const w = hiEl ? 'hi' : 'ho'
          const [si, i] = (hiEl ?? hoEl)!.getAttribute(`data-${w}`)!.split(':').map(Number)
          this.drag = { k: 'handle', id: n.id, sub: si, i, which: w, im }
        }
        this.requestRender()
        return
      }
    }
    const deep = e.ctrlKey || e.metaKey
    const id = this.hitNode(tgt, deep)
    if (this.edit && id !== this.edit.id) this.edit = null
    if (!id) {
      if (!e.shiftKey) st.setSel([])
      this.entered = null
      this.drag = { k: 'marquee', p0: p, p1: p, add: e.shiftKey, base: [...st.sel] }
      this.requestRender()
      return
    }
    const node = st.node(id)!
    const wasSelected = st.sel.includes(id)
    if (e.shiftKey) {
      st.toggleSel(id)
      if (!st.sel.includes(id)) return
    } else if (!wasSelected) st.setSel([id])
    const onLabel = !!tgt.closest('.vec-frame-label')
    if (node.type === 'frame' && !wasSelected && !e.shiftKey && !onLabel) {
      this.drag = { k: 'pending', id, p0: p, sx: e.clientX, sy: e.clientY }
      return
    }
    this.startMove(e, p)
  }

  private startHandle(name: string, p: Pt): void {
    const st = this.state
    const tops = st.topSel()
    if (!tops.length) return
    if (name === 'rot') {
      const n = st.node(tops[0])!
      const m = worldMat(st.idx, n.id)
      const c = apply(m, { x: n.w / 2, y: n.h / 2 })
      this.drag = { k: 'rotate', id: n.id, c, a0: Math.atan2(p.y - c.y, p.x - c.x), rot0: n.rot }
      return
    }
    const hf = HANDLES[name]
    if (!hf) return
    if (tops.length === 1) {
      const n = st.node(tops[0])!
      this.drag = { k: 'resize', id: n.id, hf, snap: cloneNode(n), im: inv(worldMat(st.idx, n.id)), w0: n.w, h0: n.h }
    } else {
      const b0 = unionBox(tops.map((id) => st.boxOf(id)))!
      this.drag = { k: 'resizeMulti', hf, b0, items: tops.map((id) => ({ id, snap: cloneNode(st.node(id)!), b: st.boxOf(id) })) }
    }
  }

  private startMove(e: PointerEvent, p: Pt): void {
    const st = this.state
    if (e.altKey) st.duplicate(0)
    const ids = st.topSel().filter((id) => !st.node(id)?.locked)
    if (!ids.length) return
    const idx = st.idx
    const items = ids.map((id) => {
      const n = st.node(id)!
      const pm = idx.get(id)?.parent ? worldMat(idx, idx.get(id)!.parent!.id) : IDENT
      return { id, x: n.x, y: n.y, im: inv(pm) }
    })
    const b0 = unionBox(ids.map((id) => st.boxOf(id)))!
    const skip = new Set<string>()
    for (const id of ids) {
      skip.add(id)
      for (const f of idx.values()) if (isAncestor(idx, id, f.node.id)) skip.add(f.node.id)
    }
    const xs: Cand[] = []
    const ys: Cand[] = []
    for (const [id, f] of idx) {
      if (skip.has(id) || !f.node.visible) continue
      const b = st.boxOf(id)
      for (const v of [b.x, b.x + b.w / 2, b.x + b.w]) xs.push({ v, box: b })
      for (const v of [b.y, b.y + b.h / 2, b.y + b.h]) ys.push({ v, box: b })
    }
    this.drag = { k: 'move', p0: p, items, b0, xs, ys, moved: false }
  }

  private onMove(e: PointerEvent): void {
    const p = this.toWorld(e.clientX, e.clientY)
    const d = this.drag
    if (!d) {
      if (this.tool === 'pen' && this.pen) {
        this.pen.cursor = p
        this.requestRender()
      }
      if (this.tool === 'select') {
        const id = this.hitNode(e.target as Element, false)
        if (id !== this.hover) {
          this.hover = id
          this.requestRender()
        }
      }
      return
    }
    const st = this.state
    switch (d.k) {
      case 'pan':
        this.view = { ...this.view, x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy }
        this.afterView()
        break
      case 'pending':
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 4) {
          st.setSel([])
          this.drag = { k: 'marquee', p0: d.p0, p1: p, add: false, base: [] }
          this.requestRender()
        }
        break
      case 'marquee':
        d.p1 = p
        this.requestRender()
        break
      case 'move': {
        let dx = p.x - d.p0.x
        let dy = p.y - d.p0.y
        if (!d.moved && Math.hypot(dx, dy) * this.view.s < 3) return
        d.moved = true
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0
          else dx = 0
        }
        this.guides = []
        if (!e.ctrlKey && !e.metaKey) {
          const th = 6 / this.view.s
          const mine = { x: [d.b0.x + dx, d.b0.x + d.b0.w / 2 + dx, d.b0.x + d.b0.w + dx], y: [d.b0.y + dy, d.b0.y + d.b0.h / 2 + dy, d.b0.y + d.b0.h + dy] }
          let bx: { diff: number; c: Cand } | null = null
          let by: { diff: number; c: Cand } | null = null
          for (const v of mine.x) for (const c of d.xs) if (Math.abs(c.v - v) < th && (!bx || Math.abs(c.v - v) < Math.abs(bx.diff))) bx = { diff: c.v - v, c }
          for (const v of mine.y) for (const c of d.ys) if (Math.abs(c.v - v) < th && (!by || Math.abs(c.v - v) < Math.abs(by.diff))) by = { diff: c.v - v, c }
          if (bx && !e.shiftKey) dx += bx.diff
          if (by && !e.shiftKey) dy += by.diff
          const moved: Box = { x: d.b0.x + dx, y: d.b0.y + dy, w: d.b0.w, h: d.b0.h }
          if (bx && !e.shiftKey) this.guides.push({ x: bx.c.v, box: unionBox([moved, bx.c.box])! })
          if (by && !e.shiftKey) this.guides.push({ y: by.c.v, box: unionBox([moved, by.c.box])! })
        }
        for (const it of d.items) {
          const n = st.node(it.id)
          if (!n) continue
          const l = applyVec(it.im, { x: dx, y: dy })
          n.x = it.x + l.x
          n.y = it.y + l.y
        }
        st.refitUp(d.items.map((i) => i.id))
        st.changed()
        break
      }
      case 'resize': {
        const n = st.node(d.id)
        if (!n) return
        const [fx, fy] = d.hf
        const q = apply(d.im, p)
        const alt = e.altKey
        let w = d.w0
        let h = d.h0
        if (fx !== 0.5) w = (alt ? 2 * (q.x - d.w0 / 2) : q.x - (1 - fx) * d.w0) * (fx > 0.5 ? 1 : -1)
        if (fy !== 0.5) h = (alt ? 2 * (q.y - d.h0 / 2) : q.y - (1 - fy) * d.h0) * (fy > 0.5 ? 1 : -1)
        if (e.shiftKey && fx !== 0.5 && fy !== 0.5 && d.w0 > 0 && d.h0 > 0) {
          const k = Math.max(w / d.w0, h / d.h0)
          w = d.w0 * k
          h = d.h0 * k
        }
        w = Math.max(1, w)
        h = Math.max(1, h)
        Object.assign(n, cloneNode(d.snap))
        resizeAround(n, alt ? 0.5 : 1 - fx, alt ? 0.5 : 1 - fy, w, h)
        st.refitUp([n.id])
        st.changed()
        break
      }
      case 'resizeMulti': {
        const [fx, fy] = d.hf
        const { b0 } = d
        const ax = b0.x + (1 - fx) * b0.w
        const ay = b0.y + (1 - fy) * b0.h
        let kx = 1
        let ky = 1
        if (fx !== 0.5) kx = Math.max(0.01, ((p.x - ax) * (fx > 0.5 ? 1 : -1)) / Math.max(b0.w, 1e-6))
        if (fy !== 0.5) ky = Math.max(0.01, ((p.y - ay) * (fy > 0.5 ? 1 : -1)) / Math.max(b0.h, 1e-6))
        if (e.shiftKey && fx !== 0.5 && fy !== 0.5) kx = ky = Math.max(kx, ky)
        for (const it of d.items) {
          const n = st.node(it.id)
          if (!n) continue
          Object.assign(n, cloneNode(it.snap))
          resizeAround(n, 0, 0, Math.max(1, it.snap.w * kx), Math.max(1, it.snap.h * ky))
          st.changed()
          const nb = st.boxOf(it.id)
          const tx = ax + (it.b.x - ax) * kx
          const ty = ay + (it.b.y - ay) * ky
          st.move([it.id], tx - nb.x, ty - nb.y)
        }
        break
      }
      case 'rotate': {
        const n = st.node(d.id)
        if (!n) return
        let r = d.rot0 + deg(Math.atan2(p.y - d.c.y, p.x - d.c.x) - d.a0)
        if (e.shiftKey) r = Math.round(r / 15) * 15
        n.rot = norm360(r)
        st.refitUp([n.id])
        st.changed()
        break
      }
      case 'create':
        this.createMove(d, e, p)
        break
      case 'anchor': {
        const n = st.node(d.id)
        if (!n) return
        const a = n.sub![d.sub].pts[d.i]
        const l = applyVec(d.im, { x: p.x - d.start.x, y: p.y - d.start.y })
        if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) * this.view.s < 2) return
        d.moved = true
        a.x = d.orig.x + l.x
        a.y = d.orig.y + l.y
        st.changed()
        break
      }
      case 'handle': {
        const n = st.node(d.id)
        if (!n) return
        const a = n.sub![d.sub].pts[d.i]
        const q = apply(d.im, p)
        const v = { x: q.x - a.x, y: q.y - a.y }
        a[d.which] = v
        const other = d.which === 'hi' ? 'ho' : 'hi'
        if (!e.altKey && a[other]) a[other] = { x: -v.x, y: -v.y }
        st.changed()
        break
      }
      case 'penAnchor': {
        const pen = this.pen
        if (!pen) return
        const a = pen.pts[d.i]
        const v = { x: p.x - a.x, y: p.y - a.y }
        if (Math.hypot(v.x, v.y) * this.view.s > 3) {
          a.ho = v
          a.hi = { x: -v.x, y: -v.y }
        }
        this.requestRender()
        break
      }
    }
  }

  private createMove(d: Extract<Drag, { k: 'create' }>, e: PointerEvent, p: Pt): void {
    const st = this.state
    if (!d.node) {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return
      d.node =
        d.tool === 'line'
          ? makeNode('path', { w: 0, h: 0, sub: [{ closed: false, pts: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }] })
          : d.tool === 'text'
            ? makeNode('text', { text: '', fixedW: true })
            : makeNode(d.tool === 'frame' ? 'frame' : d.tool === 'ellipse' ? 'ellipse' : 'rect', { w: 0, h: 0 })
      st.add(d.node, d.parentId)
    }
    const a = apply(d.pinv, d.p0)
    const b = apply(d.pinv, p)
    const n = d.node
    if (d.tool === 'line') {
      let q = b
      if (e.shiftKey) {
        const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4)
        const len = dist(a, b)
        q = { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len }
      }
      n.x = Math.min(a.x, q.x)
      n.y = Math.min(a.y, q.y)
      n.w = Math.abs(q.x - a.x)
      n.h = Math.abs(q.y - a.y)
      n.sub = [{ closed: false, pts: [{ x: a.x - n.x, y: a.y - n.y }, { x: q.x - n.x, y: q.y - n.y }] }]
    } else {
      let dx = b.x - a.x
      let dy = b.y - a.y
      if (e.shiftKey && d.tool !== 'text') {
        const m = Math.max(Math.abs(dx), Math.abs(dy))
        dx = Math.sign(dx || 1) * m
        dy = Math.sign(dy || 1) * m
      }
      const x1 = e.altKey ? a.x - dx : a.x
      const y1 = e.altKey ? a.y - dy : a.y
      n.x = Math.min(x1, a.x + dx)
      n.y = Math.min(y1, a.y + dy)
      n.w = Math.abs(a.x + dx - x1)
      n.h = Math.abs(a.y + dy - y1)
      if (n.type === 'text') layoutText(n)
    }
    st.changed()
  }

  private onUp(e: PointerEvent): void {
    const d = this.drag
    if (this.svg.hasPointerCapture(e.pointerId)) this.svg.releasePointerCapture(e.pointerId)
    if (!d) return
    const st = this.state
    this.drag = null
    this.guides = []
    switch (d.k) {
      case 'pan':
        this.updateCursor()
        break
      case 'pending':
        break
      case 'marquee': {
        this.finishMarquee(d)
        break
      }
      case 'move':
        if (d.moved) {
          this.dropIntoFrames(d.items.map((i) => i.id))
          st.commit()
          this.host.onChange()
        }
        break
      case 'resize':
      case 'resizeMulti':
      case 'rotate':
        st.commit()
        this.host.onChange()
        break
      case 'create':
        this.finishCreate(d, e)
        break
      case 'anchor':
      case 'handle': {
        const n = st.node(d.id)
        if (n) normalizePath(n)
        st.changed()
        if (d.k === 'handle' || d.moved) {
          st.commit()
          this.host.onChange()
        }
        break
      }
      case 'penAnchor':
        break
    }
    this.requestRender()
  }

  private finishMarquee(d: Extract<Drag, { k: 'marquee' }>): void {
    const st = this.state
    const box: Box = { x: Math.min(d.p0.x, d.p1.x), y: Math.min(d.p0.y, d.p1.y), w: Math.abs(d.p0.x - d.p1.x), h: Math.abs(d.p0.y - d.p1.y) }
    if (box.w * this.view.s < 3 && box.h * this.view.s < 3) return
    const hit: string[] = []
    const visit = (list: VNode[]): void => {
      for (const n of list) {
        if (!n.visible || n.locked) continue
        const b = st.boxOf(n.id)
        const hits = b.x <= box.x + box.w && box.x <= b.x + b.w && b.y <= box.y + box.h && box.y <= b.y + b.h
        if (n.type === 'frame') {
          const inside = b.x >= box.x && b.y >= box.y && b.x + b.w <= box.x + box.w && b.y + b.h <= box.y + box.h
          if (inside) hit.push(n.id)
          else if (hits) visit(n.children ?? [])
        } else if (hits) hit.push(n.id)
      }
    }
    visit(st.doc.nodes)
    st.setSel(d.add ? [...new Set([...d.base, ...hit])] : hit)
  }

  /** После перетаскивания переносит узлы во фрейм под их центром (или обратно на холст) */
  private dropIntoFrames(ids: string[]): void {
    const st = this.state
    const skip = new Set<string>()
    for (const id of ids) {
      skip.add(id)
      for (const f of st.idx.values()) if (isAncestor(st.idx, id, f.node.id)) skip.add(f.node.id)
    }
    let changed = false
    for (const id of ids) {
      const f = st.idx.get(id)
      if (!f || (f.parent && f.parent.type !== 'frame')) continue
      const b = st.boxOf(id)
      const target = this.frameAt({ x: b.x + b.w / 2, y: b.y + b.h / 2 }, skip)
      const cur = f.parent?.id ?? null
      if (target === cur) continue
      st.reparent(id, target)
      changed = true
    }
    if (changed) st.setSel(ids)
  }

  private finishCreate(d: Extract<Drag, { k: 'create' }>, e: PointerEvent): void {
    const st = this.state
    let n = d.node
    if (!n) {
      const a = apply(d.pinv, d.p0)
      if (d.tool === 'text') {
        n = makeNode('text', { x: a.x, y: a.y, text: '' })
        st.add(n, d.parentId)
        st.setSel([n.id])
        this.beginTextEdit(n.id, true)
        return
      }
      if (d.tool === 'line') n = makeNode('path', { x: a.x, y: a.y, w: 120, h: 0, sub: [{ closed: false, pts: [{ x: 0, y: 0 }, { x: 120, y: 0 }] }] })
      else if (d.tool === 'frame') n = makeNode('frame', { x: a.x, y: a.y, w: 400, h: 300 })
      else n = makeNode(d.tool === 'ellipse' ? 'ellipse' : 'rect', { x: a.x, y: a.y, w: 100, h: 100 })
      st.add(n, d.parentId)
    } else if (n.type === 'path') {
      normalizePath(n)
    }
    void e
    if (n.type === 'text') {
      st.setSel([n.id])
      this.beginTextEdit(n.id, true)
      return
    }
    st.setSel([n.id])
    st.changed()
    st.commit()
    this.host.onChange()
    this.setTool('select')
  }

  // ───────────── перо ─────────────
  private penDown(e: PointerEvent, p: Pt): void {
    if (!this.pen) this.pen = { pts: [], cursor: p }
    const pen = this.pen
    if (pen.pts.length > 2 && dist(this.toScreen(p), this.toScreen(pen.pts[0])) < 9) {
      this.finishPen(true)
      return
    }
    const a: Anchor = { x: p.x, y: p.y }
    if (e.shiftKey && pen.pts.length) {
      const last = pen.pts[pen.pts.length - 1]
      const ang = Math.round(Math.atan2(p.y - last.y, p.x - last.x) / (Math.PI / 4)) * (Math.PI / 4)
      const len = dist(last, p)
      a.x = last.x + Math.cos(ang) * len
      a.y = last.y + Math.sin(ang) * len
    }
    pen.pts.push(a)
    this.drag = { k: 'penAnchor', i: pen.pts.length - 1 }
    this.requestRender()
  }

  finishPen(closed = false): void {
    const pen = this.pen
    if (!pen) return
    this.pen = null
    this.drag = null
    const pts = pen.pts
    if (pts.length > 1 && !closed && dist(pts[pts.length - 1], pts[pts.length - 2]) * this.view.s < 3) pts.pop()
    if (pts.length < 2) {
      this.requestRender()
      return
    }
    const parentId = this.frameAt(pts[0])
    const im = parentId ? inv(worldMat(this.state.idx, parentId)) : IDENT
    const local = pts.map((a) => {
      const q = apply(im, a)
      const o: Anchor = { x: q.x, y: q.y }
      if (a.hi) o.hi = applyVec(im, a.hi)
      if (a.ho) o.ho = applyVec(im, a.ho)
      return o
    })
    const n = makeNode('path', { w: 0, h: 0, sub: [{ closed, pts: local }], fill: closed ? '#d9d9d9' : null })
    this.state.add(n, parentId)
    this.state.setSel([n.id])
    this.state.commit()
    this.host.onChange()
    this.tool = 'select'
    this.host.onTool('select')
    this.updateCursor()
    this.requestRender()
  }

  get penActive(): boolean {
    return !!this.pen
  }

  /** Сбрасывает незавершённые действия (перо, правка контура), например перед отменой */
  cancelTransient(): void {
    this.pen = null
    this.edit = null
    this.drag = null
    this.requestRender()
  }

  // ───────────── правка контура ─────────────
  enterPathEdit(id: string): void {
    const n = this.state.node(id)
    if (!n || n.type !== 'path' || n.locked) return
    this.state.setSel([id])
    this.edit = { id, sub: 0, sel: null }
    this.requestRender()
  }
  exitPathEdit(): void {
    if (!this.edit) return
    this.edit = null
    this.requestRender()
  }
  get editing(): boolean {
    return !!this.edit
  }

  deleteAnchor(): boolean {
    const e = this.edit
    if (!e || e.sel === null) return false
    const n = this.state.node(e.id)
    if (!n?.sub) return false
    const sub = n.sub[e.sub]
    sub.pts.splice(e.sel, 1)
    e.sel = null
    if (sub.pts.length < 2) {
      this.edit = null
      this.state.remove([n.id])
    } else normalizePath(n)
    this.state.changed()
    this.state.commit()
    this.host.onChange()
    return true
  }

  private toggleSmooth(si: number, i: number): void {
    const n = this.state.node(this.edit!.id)
    if (!n?.sub) return
    const sub = n.sub[si]
    const a = sub.pts[i]
    if (a.hi || a.ho) {
      delete a.hi
      delete a.ho
    } else {
      const prev = sub.pts[(i - 1 + sub.pts.length) % sub.pts.length]
      const next = sub.pts[(i + 1) % sub.pts.length]
      const dx = next.x - prev.x
      const dy = next.y - prev.y
      const len = Math.hypot(dx, dy) || 1
      const k = Math.min(dist(a, prev), dist(a, next)) / 3 / len
      a.hi = { x: -dx * k, y: -dy * k }
      a.ho = { x: dx * k, y: dy * k }
    }
    this.state.changed()
    this.state.commit()
    this.host.onChange()
  }

  private onDblClick(e: MouseEvent): void {
    if (this.tool === 'pen') {
      this.finishPen()
      return
    }
    if (this.tool !== 'select') return
    const st = this.state
    // из-за захвата указателя e.target у dblclick — сам svg, поэтому ищем элемент под курсором
    const tgt = (document.elementFromPoint(e.clientX, e.clientY) ?? e.target) as Element
    if (this.edit) {
      const aEl = tgt.closest('[data-a]')
      if (aEl) {
        const [si, i] = aEl.getAttribute('data-a')!.split(':').map(Number)
        this.toggleSmooth(si, i)
        return
      }
      const n = st.node(this.edit.id)
      const p = this.toWorld(e.clientX, e.clientY)
      if (n?.sub && tgt.closest(`[data-id="${n.id}"]`)) {
        const q = apply(inv(worldMat(st.idx, n.id)), p)
        const sub = n.sub[this.edit.sub]
        const hit = nearestOnSub(sub, q)
        if (hit && hit.d * this.view.s < 12) {
          const at = splitSegment(sub, hit.seg, hit.t)
          this.edit.sel = at
          st.changed()
          st.commit()
          this.host.onChange()
        }
      }
      return
    }
    const id = this.hitNode(tgt, true)
    if (!id) return
    const node = st.node(id)!
    const top = this.hitNode(tgt, false)
    if (top && top !== id && st.node(top)?.type === 'group') {
      this.entered = top
      st.setSel([id])
      return
    }
    if (node.type === 'text') this.beginTextEdit(id, false)
    else if (node.type === 'path') this.enterPathEdit(id)
  }

  // ───────────── текст ─────────────
  beginTextEdit(id: string, created: boolean): void {
    const n = this.state.node(id)
    if (!n || n.type !== 'text') return
    if (this.textEdit) this.endTextEdit()
    const ta = document.createElement('textarea')
    ta.className = 'vec-text-edit'
    ta.value = n.text ?? ''
    ta.spellcheck = false
    ta.addEventListener('input', () => {
      this.state.patch([id], { text: ta.value })
      this.positionTextEdit()
    })
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault()
        this.endTextEdit()
        this.svg.focus({ preventScroll: true })
      }
    })
    ta.addEventListener('blur', () => {
      if (this.textEdit?.ta === ta) this.endTextEdit()
    })
    this.root.appendChild(ta)
    this.textEdit = { id, ta, created }
    this.requestRender()
    setTimeout(() => {
      ta.focus()
      ta.select()
    })
  }

  endTextEdit(): void {
    const te = this.textEdit
    if (!te) return
    this.textEdit = null
    te.ta.remove()
    const st = this.state
    const n = st.node(te.id)
    if (n) {
      if (!(n.text ?? '').trim()) {
        st.remove([n.id])
      } else {
        layoutText(n)
        st.changed()
      }
      st.commit()
      this.host.onChange()
    }
    if (te.created && this.tool === 'text') this.setTool('select')
    this.requestRender()
  }

  get textEditing(): boolean {
    return !!this.textEdit
  }

  private positionTextEdit(): void {
    const te = this.textEdit
    if (!te) return
    const n = this.state.node(te.id)
    if (!n) return
    const m = worldMat(this.state.idx, n.id)
    const o = this.toScreen(apply(m, { x: 0, y: 0 }))
    const s = this.view.s
    const size = (n.size ?? 16) * s
    const ta = te.ta
    ta.style.left = `${o.x}px`
    ta.style.top = `${o.y}px`
    ta.style.fontFamily = `'${n.font ?? 'Segoe UI'}', 'Segoe UI', Arial, sans-serif`
    ta.style.fontSize = `${size}px`
    ta.style.fontWeight = n.bold ? '700' : '400'
    ta.style.fontStyle = n.italic ? 'italic' : 'normal'
    ta.style.lineHeight = '1.25'
    ta.style.textAlign = n.align ?? 'left'
    ta.style.color = n.fill ?? '#000'
    ta.style.width = `${Math.max(n.w * s + (n.fixedW ? 0 : size * 0.6), 24)}px`
    ta.style.height = `${Math.max(n.h * s, size * 1.25)}px`
    ta.style.whiteSpace = n.fixedW ? 'pre-wrap' : 'pre'
    ta.style.transform = `rotate(${Math.atan2(m[1], m[0])}rad)`
  }

  // ───────────── клавиши ─────────────
  keyDown(e: KeyboardEvent): boolean {
    if (this.textEdit) return false
    if (e.code === 'Space' && !e.repeat) {
      this.space = true
      this.updateCursor()
      return true
    }
    if (e.code === 'Space') return true
    return false
  }

  nudge(dx: number, dy: number): void {
    const ids = this.state.topSel().filter((id) => !this.state.node(id)?.locked)
    if (!ids.length) return
    this.state.move(ids, dx, dy)
    this.state.commit()
    this.host.onChange()
  }

  cancel(): boolean {
    if (this.pen) {
      this.finishPen()
      return true
    }
    if (this.edit) {
      this.exitPathEdit()
      return true
    }
    if (this.entered) {
      this.entered = null
      return true
    }
    if (this.tool !== 'select') {
      this.setTool('select')
      return true
    }
    if (this.state.sel.length) {
      this.state.setSel([])
      return true
    }
    return false
  }

  /** Выбранные узлы без блокировки, доступные для перетаскивания и преобразований */
  topUnlocked(): string[] {
    return topLevelIds(this.state.idx, this.state.sel).filter((id) => !this.state.node(id)?.locked)
  }

  selectedWorldBox(): Box | null {
    return this.state.selBox()
  }

  nodeBox(id: string): Box {
    return worldBox(this.state.idx, id)
  }
}
