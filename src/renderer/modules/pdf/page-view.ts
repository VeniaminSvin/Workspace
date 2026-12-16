import type { PDFPageProxy, PageViewport, RenderTask } from 'pdfjs-dist'
import { h } from '../../core/dom'
import { CSS_UNITS, pdfjs } from './pdfjs'
import type { Rect } from './annots'

const MAX_CANVAS_PIXELS = 16_777_216

export class PageView {
  readonly el: HTMLDivElement
  readonly canvasHost = h('div', { class: 'pg-canvas' })
  readonly textLayer = h('div', { class: 'textLayer pg-text' })
  readonly hlLayer = h('div', { class: 'pg-layer pg-hl' })
  readonly searchLayer = h('div', { class: 'pg-layer pg-search' })
  readonly linkLayer = h('div', { class: 'pg-layer pg-links' })
  readonly annotLayer = h('div', { class: 'pg-layer pg-annots' })
  readonly drawLayer = h('div', { class: 'pg-layer pg-draw' })

  page: PDFPageProxy | null = null
  base: PageViewport | null = null
  size = { w: 612, h: 792 }
  top = 0
  left = 0
  width = 0
  height = 0
  k = CSS_UNITS
  rendered = false
  renderedK = 0
  rendering = false
  private canvas: HTMLCanvasElement | null = null
  private task: RenderTask | null = null
  private textBuilt = false
  private linksBuilt = false

  constructor(readonly index: number) {
    this.el = h(
      'div',
      { class: 'pdf-page', dataset: { page: String(index) } },
      this.canvasHost,
      this.hlLayer,
      this.textLayer,
      this.searchLayer,
      this.linkLayer,
      this.annotLayer,
      this.drawLayer
    )
  }

  setPage(page: PDFPageProxy): void {
    this.page = page
    this.base = page.getViewport({ scale: 1 })
    this.size = { w: this.base.width, h: this.base.height }
  }

  setSize(w: number, hgt: number): void {
    this.size = { w, h: hgt }
  }

  layout(k: number): void {
    this.k = k
    this.width = this.size.w * k
    this.height = this.size.h * k
    this.el.style.width = `${this.width}px`
    this.el.style.height = `${this.height}px`
    this.el.style.setProperty('--total-scale-factor', String(k))
    this.el.style.setProperty('--scale-round-x', '1px')
    this.el.style.setProperty('--scale-round-y', '1px')
  }

  place(left: number, top: number): void {
    this.left = left
    this.top = top
    this.el.style.transform = `translate(${left}px, ${top}px)`
  }

  /** Прямоугольник PDF-пространства -> проценты относительно страницы */
  pctRect(r: Rect): { left: string; top: string; width: string; height: string } {
    const [x1, y1, x2, y2] = this.toView(r)
    return {
      left: `${(x1 / this.size.w) * 100}%`,
      top: `${(y1 / this.size.h) * 100}%`,
      width: `${((x2 - x1) / this.size.w) * 100}%`,
      height: `${((y2 - y1) / this.size.h) * 100}%`
    }
  }

  /** PDF-пространство -> координаты просмотра в пунктах (масштаб 1, с учётом поворота) */
  ptToView(x: number, y: number): [number, number] {
    if (!this.base) return [x, y]
    const p = this.base.convertToViewportPoint(x, y)
    return [p[0], p[1]]
  }

  /** PDF-пространство -> координаты просмотра в пунктах (масштаб 1, с учётом поворота) */
  toView(r: Rect): Rect {
    if (!this.base) return r
    const a = this.base.convertToViewportPoint(r[0], r[1])
    const b = this.base.convertToViewportPoint(r[2], r[3])
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]
  }

  /** Координаты просмотра (пункты) -> PDF-пространство */
  toPdf(x: number, y: number): [number, number] {
    if (!this.base) return [x, y]
    const p = this.base.convertToPdfPoint(x, y)
    return [p[0], p[1]]
  }

  rectToPdf(x1: number, y1: number, x2: number, y2: number): Rect {
    const a = this.toPdf(x1, y1)
    const b = this.toPdf(x2, y2)
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]
  }

  async render(onLink: (link: { url?: string; dest?: unknown }) => void): Promise<void> {
    if (!this.page || this.rendering) return
    const k = this.k
    this.rendering = true
    try {
      const dpr = window.devicePixelRatio || 1
      let out = k * dpr
      const w0 = this.size.w * out
      const h0 = this.size.h * out
      if (w0 * h0 > MAX_CANVAS_PIXELS) out *= Math.sqrt(MAX_CANVAS_PIXELS / (w0 * h0))
      const viewport = this.page.getViewport({ scale: out })
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(viewport.width)
      canvas.height = Math.floor(viewport.height)
      this.task = this.page.render({
        canvas,
        viewport,
        annotationMode: pdfjs.AnnotationMode.ENABLE
      })
      await this.task.promise
      this.canvas?.remove()
      this.canvas = canvas
      this.canvasHost.append(canvas)
      this.rendered = true
      this.renderedK = k
      if (!this.textBuilt) await this.buildText()
      if (!this.linksBuilt) await this.buildLinks(onLink)
    } catch (e) {
      const name = (e as { name?: string })?.name
      if (name !== 'RenderingCancelledException') console.warn('page render failed', this.index, e)
    } finally {
      this.rendering = false
      this.task = null
    }
  }

  private async buildText(): Promise<void> {
    if (!this.page) return
    this.textBuilt = true
    const layer = new pdfjs.TextLayer({
      textContentSource: this.page.streamTextContent(),
      container: this.textLayer,
      viewport: this.page.getViewport({ scale: this.k })
    })
    await layer.render()
  }

  private async buildLinks(onLink: (link: { url?: string; dest?: unknown }) => void): Promise<void> {
    if (!this.page || !this.base) return
    this.linksBuilt = true
    const annots = await this.page.getAnnotations({ intent: 'display' })
    for (const a of annots as {
      subtype: string
      rect: number[]
      url?: string
      unsafeUrl?: string
      dest?: unknown
    }[]) {
      if (a.subtype !== 'Link' || (!a.url && !a.dest && !a.unsafeUrl)) continue
      const p = this.pctRect(a.rect as Rect)
      const el = h('a', {
        class: 'pg-link',
        href: '#',
        style: `left:${p.left};top:${p.top};width:${p.width};height:${p.height}`,
        onclick: (e: Event) => {
          e.preventDefault()
          onLink({ url: a.url ?? a.unsafeUrl, dest: a.dest })
        }
      })
      this.linkLayer.append(el)
    }
  }

  release(): void {
    this.task?.cancel()
    this.task = null
    if (this.canvas) {
      this.canvas.width = 0
      this.canvas.height = 0
      this.canvas.remove()
      this.canvas = null
    }
    this.rendered = false
  }

  destroy(): void {
    this.release()
    this.page?.cleanup()
    this.el.remove()
  }
}
