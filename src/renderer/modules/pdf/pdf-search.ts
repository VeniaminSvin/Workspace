import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Rect } from './annots'

interface Item {
  start: number
  end: number
  str: string
  fam: string
  tr: number[]
  w: number
  h: number
}
interface PageText {
  str: string
  items: Item[]
}

let measureCtx: CanvasRenderingContext2D | null = null
const widthCache = new Map<string, number>()
function measure(fam: string, s: string): number {
  if (!s) return 0
  const key = `${fam}|${s}`
  const hit = widthCache.get(key)
  if (hit !== undefined) return hit
  measureCtx ??= document.createElement('canvas').getContext('2d')!
  measureCtx.font = `100px ${fam}, sans-serif`
  const w = measureCtx.measureText(s).width
  if (widthCache.size > 20000) widthCache.clear()
  widthCache.set(key, w)
  return w
}

// Доля ширины элемента, занимаемая первыми idx символами (с учётом пропорциональных шрифтов)
function fraction(it: Item, idx: number): number {
  const total = measure(it.fam, it.str)
  if (!total) return idx / Math.max(1, it.str.length)
  return measure(it.fam, it.str.slice(0, idx)) / total
}

export interface Hit {
  page: number
  rects: Rect[]
}

export class PdfSearch {
  private texts: (PageText | null)[]
  private token = 0

  constructor(private pdf: PDFDocumentProxy) {
    this.texts = new Array(pdf.numPages).fill(null)
  }

  private async pageText(i: number): Promise<PageText> {
    const cached = this.texts[i]
    if (cached) return cached
    const page = await this.pdf.getPage(i + 1)
    const content = await page.getTextContent()
    let str = ''
    const items: Item[] = []
    for (const it of content.items as { str?: string; transform?: number[]; width?: number; height?: number; hasEOL?: boolean; fontName?: string }[]) {
      if (typeof it.str !== 'string') continue
      const start = str.length
      str += it.str
      const fam = (content.styles as Record<string, { fontFamily?: string }>)[it.fontName ?? '']?.fontFamily ?? 'sans-serif'
      items.push({ start, end: str.length, str: it.str, fam, tr: it.transform ?? [1, 0, 0, 1, 0, 0], w: it.width ?? 0, h: it.height ?? 0 })
      if (it.hasEOL) str += ' '
    }
    const pt = { str, items }
    this.texts[i] = pt
    return pt
  }

  private rectsFor(pt: PageText, s: number, e: number): Rect[] {
    const out: Rect[] = []
    for (const it of pt.items) {
      if (it.end <= s || it.start >= e || it.end === it.start) continue
      const len = it.end - it.start
      const f0 = fraction(it, Math.max(s, it.start) - it.start)
      const f1 = Math.min(e, it.end) - it.start >= len ? 1 : fraction(it, Math.min(e, it.end) - it.start)
      const [a, b, , , x, y] = it.tr
      const norm = Math.hypot(a, b) || 1
      const dx = a / norm
      const dy = b / norm
      const nx = -dy
      const ny = dx
      const hgt = it.h || Math.hypot(it.tr[2], it.tr[3]) || 10
      const sx = x + dx * it.w * f0
      const sy = y + dy * it.w * f0
      const ex = x + dx * it.w * f1
      const ey = y + dy * it.w * f1
      const down = hgt * 0.2
      const pts = [
        [sx - nx * down, sy - ny * down],
        [ex - nx * down, ey - ny * down],
        [ex + nx * hgt, ey + ny * hgt],
        [sx + nx * hgt, sy + ny * hgt]
      ]
      const xs = pts.map((p) => p[0])
      const ys = pts.map((p) => p[1])
      out.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
    }
    return out
  }

  cancel(): void {
    this.token++
  }

  async search(
    query: string,
    caseSensitive: boolean,
    onHits: (hits: Hit[], done: boolean, scanned: number) => void
  ): Promise<void> {
    const my = ++this.token
    const q = caseSensitive ? query : query.toLowerCase()
    if (!q.trim()) {
      onHits([], true, 0)
      return
    }
    const hits: Hit[] = []
    for (let i = 0; i < this.pdf.numPages; i++) {
      if (my !== this.token) return
      const pt = await this.pageText(i)
      if (my !== this.token) return
      const hay = caseSensitive ? pt.str : pt.str.toLowerCase()
      let from = 0
      let found = false
      while (true) {
        const idx = hay.indexOf(q, from)
        if (idx < 0) break
        hits.push({ page: i, rects: this.rectsFor(pt, idx, idx + q.length) })
        from = idx + Math.max(1, q.length)
        found = true
      }
      if (found && (i % 8 === 0 || i === this.pdf.numPages - 1)) onHits([...hits], false, i + 1)
      if (i % 20 === 19) await new Promise((r) => setTimeout(r))
    }
    if (my === this.token) onHits([...hits], true, this.pdf.numPages)
  }
}
