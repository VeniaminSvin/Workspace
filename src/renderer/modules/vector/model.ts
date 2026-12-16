export type NodeType = 'frame' | 'group' | 'rect' | 'ellipse' | 'path' | 'text' | 'image'
export type Dash = 'solid' | 'dash' | 'dot'
export type TextAlign = 'left' | 'center' | 'right'

export interface Pt {
  x: number
  y: number
}
export interface Box {
  x: number
  y: number
  w: number
  h: number
}
/** hi / ho — смещения ручек относительно якоря */
export interface Anchor extends Pt {
  hi?: Pt
  ho?: Pt
}
export interface Sub {
  pts: Anchor[]
  closed: boolean
}

export interface VNode {
  id: string
  type: NodeType
  name: string
  x: number
  y: number
  w: number
  h: number
  rot: number
  opacity: number
  visible: boolean
  locked: boolean
  fill: string | null
  stroke: string | null
  sw: number
  dash: Dash
  radius: number
  text?: string
  font?: string
  size?: number
  bold?: boolean
  italic?: boolean
  align?: TextAlign
  fixedW?: boolean
  sub?: Sub[]
  evenodd?: boolean
  href?: string
  children?: VNode[]
  clip?: boolean
}

export interface VDoc {
  nodes: VNode[]
  assets: Record<string, string>
}

export const DEFAULT_FONT = 'Segoe UI'
export const FONTS = ['Segoe UI', 'Arial', 'Calibri', 'Verdana', 'Tahoma', 'Georgia', 'Times New Roman', 'Consolas', 'Courier New', 'Comic Sans MS', 'Impact']
export const INK = '#1e1e1e'
export const SHAPE_FILL = '#d9d9d9'

// ───────────── матрицы ─────────────
export type Mat = [number, number, number, number, number, number]
export const IDENT: Mat = [1, 0, 0, 1, 0, 0]

export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ]
}

export function inv(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2]
  if (Math.abs(det) < 1e-12) return IDENT
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det]
}

export function apply(m: Mat, p: Pt): Pt {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }
}

export function applyVec(m: Mat, p: Pt): Pt {
  return { x: m[0] * p.x + m[2] * p.y, y: m[1] * p.x + m[3] * p.y }
}

export const rad = (deg: number): number => (deg * Math.PI) / 180
export const deg = (r: number): number => (r * 180) / Math.PI

/** Локальная матрица узла: перенос на (x, y) и поворот вокруг центра */
export function localMat(n: Pick<VNode, 'x' | 'y' | 'w' | 'h' | 'rot'>): Mat {
  const a = rad(n.rot)
  const c = Math.cos(a)
  const s = Math.sin(a)
  const cx = n.w / 2
  const cy = n.h / 2
  return [c, s, -s, c, cx - c * cx + s * cy + n.x, cy - s * cx - c * cy + n.y]
}

export function matCss(m: Mat): string {
  return `matrix(${m.map(num).join(' ')})`
}

export function isIdent(m: Mat): boolean {
  return m.every((v, i) => Math.abs(v - IDENT[i]) < 1e-9)
}

export function num(v: number): string {
  if (!Number.isFinite(v)) return '0'
  const r = Math.round(v * 1000) / 1000
  return Object.is(r, -0) ? '0' : String(r)
}

export function norm360(d: number): number {
  const r = ((d % 360) + 360) % 360
  return Math.abs(r - 360) < 1e-9 ? 0 : r
}

/** Записывает в узел позицию и поворот так, чтобы его матрица (в системе родителя) стала m. Масштаб и скос игнорируются. */
export function setFromMat(n: VNode, m: Mat): void {
  const a = Math.atan2(m[1], m[0])
  const c = Math.cos(a)
  const s = Math.sin(a)
  const cx = n.w / 2
  const cy = n.h / 2
  n.rot = norm360(deg(a))
  n.x = m[4] - cx + c * cx - s * cy
  n.y = m[5] - cy + s * cx + c * cy
}

// ───────────── геометрия ─────────────
export function boxOfPts(pts: Pt[]): Box {
  if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 }
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const p of pts) {
    x1 = Math.min(x1, p.x)
    y1 = Math.min(y1, p.y)
    x2 = Math.max(x2, p.x)
    y2 = Math.max(y2, p.y)
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

export function unionBox(boxes: Box[]): Box | null {
  if (!boxes.length) return null
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const b of boxes) {
    x1 = Math.min(x1, b.x)
    y1 = Math.min(y1, b.y)
    x2 = Math.max(x2, b.x + b.w)
    y2 = Math.max(y2, b.y + b.h)
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

export function boxCorners(b: Box): Pt[] {
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x + b.w, y: b.y + b.h },
    { x: b.x, y: b.y + b.h }
  ]
}

export function boxesIntersect(a: Box, b: Box): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
}

export function boxContains(outer: Box, inner: Box): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
}

export function ptInBox(p: Pt, b: Box): boolean {
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h
}

// ───────────── контуры ─────────────
function cubic(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3
}

export function segmentCtrl(a: Anchor, b: Anchor): [Pt, Pt] | null {
  if (!a.ho && !b.hi) return null
  return [
    { x: a.x + (a.ho?.x ?? 0), y: a.y + (a.ho?.y ?? 0) },
    { x: b.x + (b.hi?.x ?? 0), y: b.y + (b.hi?.y ?? 0) }
  ]
}

export function segmentAt(a: Anchor, b: Anchor, t: number): Pt {
  const c = segmentCtrl(a, b)
  if (!c) return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
  return { x: cubic(a.x, c[0].x, c[1].x, b.x, t), y: cubic(a.y, c[0].y, c[1].y, b.y, t) }
}

export function subSegments(s: Sub): [Anchor, Anchor, number][] {
  const out: [Anchor, Anchor, number][] = []
  for (let i = 1; i < s.pts.length; i++) out.push([s.pts[i - 1], s.pts[i], i])
  if (s.closed && s.pts.length > 1) out.push([s.pts[s.pts.length - 1], s.pts[0], 0])
  return out
}

export function subBounds(subs: Sub[]): Box {
  const pts: Pt[] = []
  for (const s of subs) {
    for (const p of s.pts) pts.push({ x: p.x, y: p.y })
    for (const [a, b] of subSegments(s)) {
      if (!segmentCtrl(a, b)) continue
      for (let i = 1; i < 12; i++) pts.push(segmentAt(a, b, i / 12))
    }
  }
  return boxOfPts(pts)
}

export function pathD(subs: Sub[]): string {
  let d = ''
  for (const s of subs) {
    if (!s.pts.length) continue
    d += `M${num(s.pts[0].x)} ${num(s.pts[0].y)}`
    for (const [a, b] of subSegments(s)) {
      const c = segmentCtrl(a, b)
      d += c ? `C${num(c[0].x)} ${num(c[0].y)} ${num(c[1].x)} ${num(c[1].y)} ${num(b.x)} ${num(b.y)}` : `L${num(b.x)} ${num(b.y)}`
    }
    if (s.closed) d += 'Z'
  }
  return d
}

/** Ближайшая точка контура: номер сегмента, параметр t и расстояние */
export function nearestOnSub(s: Sub, p: Pt): { seg: number; t: number; d: number; at: Pt } | null {
  let best: { seg: number; t: number; d: number; at: Pt } | null = null
  subSegments(s).forEach(([a, b], k) => {
    const N = 24
    for (let i = 0; i <= N; i++) {
      const t = i / N
      const q = segmentAt(a, b, t)
      const d = Math.hypot(q.x - p.x, q.y - p.y)
      if (!best || d < best.d) best = { seg: k, t, d, at: q }
    }
  })
  return best
}

/** Вставляет якорь на сегмент k (алгоритм де Кастельжо), сохраняя форму кривой. Возвращает индекс нового якоря. */
export function splitSegment(s: Sub, k: number, t: number): number {
  const [a, b] = subSegments(s)[k]
  const c = segmentCtrl(a, b)
  const lerp = (p: Pt, q: Pt): Pt => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t })
  let mid: Anchor
  if (!c) {
    const p = lerp(a, b)
    mid = { x: p.x, y: p.y }
  } else {
    const p01 = lerp(a, c[0])
    const p12 = lerp(c[0], c[1])
    const p23 = lerp(c[1], b)
    const p012 = lerp(p01, p12)
    const p123 = lerp(p12, p23)
    const m = lerp(p012, p123)
    a.ho = { x: p01.x - a.x, y: p01.y - a.y }
    b.hi = { x: p23.x - b.x, y: p23.y - b.y }
    mid = { x: m.x, y: m.y, hi: { x: p012.x - m.x, y: p012.y - m.y }, ho: { x: p123.x - m.x, y: p123.y - m.y } }
  }
  const wraps = s.closed && a === s.pts[s.pts.length - 1] && b === s.pts[0]
  const at = wraps ? s.pts.length : s.pts.indexOf(b)
  s.pts.splice(at, 0, mid)
  return at
}

// ───────────── индекс дерева ─────────────
export interface Found {
  node: VNode
  parent: VNode | null
  list: VNode[]
  index: number
}
export type Index = Map<string, Found>

export function buildIndex(doc: VDoc): Index {
  const idx: Index = new Map()
  const walk = (list: VNode[], parent: VNode | null): void => {
    list.forEach((node, index) => {
      idx.set(node.id, { node, parent, list, index })
      if (node.children) walk(node.children, node)
    })
  }
  walk(doc.nodes, null)
  return idx
}

export function worldMat(idx: Index, id: string): Mat {
  const chain: VNode[] = []
  let f = idx.get(id)
  while (f) {
    chain.push(f.node)
    f = f.parent ? idx.get(f.parent.id) : undefined
  }
  let m = IDENT
  for (let i = chain.length - 1; i >= 0; i--) m = mul(m, localMat(chain[i]))
  return m
}

export function parentWorldMat(idx: Index, id: string): Mat {
  const p = idx.get(id)?.parent
  return p ? worldMat(idx, p.id) : IDENT
}

export function worldCorners(idx: Index, id: string): Pt[] {
  const f = idx.get(id)
  if (!f) return []
  const m = worldMat(idx, id)
  return boxCorners({ x: 0, y: 0, w: f.node.w, h: f.node.h }).map((p) => apply(m, p))
}

export function worldBox(idx: Index, id: string): Box {
  return boxOfPts(worldCorners(idx, id))
}

export function isContainer(n: VNode): boolean {
  return n.type === 'frame' || n.type === 'group'
}

export function descendants(n: VNode, out: VNode[] = []): VNode[] {
  for (const c of n.children ?? []) {
    out.push(c)
    descendants(c, out)
  }
  return out
}

export function isAncestor(idx: Index, anc: string, id: string): boolean {
  let p = idx.get(id)?.parent
  while (p) {
    if (p.id === anc) return true
    p = idx.get(p.id)?.parent ?? null
  }
  return false
}

/** Оставляет только «верхние» выбранные узлы (без тех, чей предок тоже выбран) */
export function topLevelIds(idx: Index, ids: string[]): string[] {
  const set = new Set(ids)
  return ids.filter((id) => {
    if (!idx.has(id)) return false
    let p = idx.get(id)?.parent
    while (p) {
      if (set.has(p.id)) return false
      p = idx.get(p.id)?.parent ?? null
    }
    return true
  })
}

// ───────────── создание, копирование ─────────────
let counter = 0
export function newId(): string {
  counter++
  return `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}${counter.toString(36)}`
}

export function makeNode(type: NodeType, o: Partial<VNode> = {}): VNode {
  const n: VNode = {
    id: newId(),
    type,
    name: '',
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    rot: 0,
    opacity: 1,
    visible: true,
    locked: false,
    fill: null,
    stroke: null,
    sw: 1,
    dash: 'solid',
    radius: 0
  }
  if (type === 'rect' || type === 'ellipse') n.fill = SHAPE_FILL
  if (type === 'frame') Object.assign(n, { fill: '#ffffff', clip: true, children: [] })
  if (type === 'group') n.children = []
  if (type === 'path') Object.assign(n, { stroke: INK, sw: 2, sub: [] })
  if (type === 'text') Object.assign(n, { fill: INK, text: '', font: DEFAULT_FONT, size: 24, bold: false, italic: false, align: 'left', w: 10, h: 30 })
  return Object.assign(n, o)
}

export function cloneNode(n: VNode, fresh = false): VNode {
  const c = JSON.parse(JSON.stringify(n)) as VNode
  if (fresh) reId(c)
  return c
}

function reId(n: VNode): void {
  n.id = newId()
  n.children?.forEach(reId)
}

export function cloneDoc(d: VDoc): VDoc {
  return JSON.parse(JSON.stringify(d)) as VDoc
}

// ───────────── текст ─────────────
let measureCtx: CanvasRenderingContext2D | null | undefined
let textMeasurer: ((font: string, s: string) => number) | null = null
export function setTextMeasurer(fn: ((font: string, s: string) => number) | null): void {
  textMeasurer = fn
}

export function fontStack(font?: string): string {
  const f = font || DEFAULT_FONT
  return `'${f.replace(/['"]/g, '')}', 'Segoe UI', Arial, sans-serif`
}

export function fontCss(n: VNode): string {
  return `${n.italic ? 'italic ' : ''}${n.bold ? 700 : 400} ${n.size ?? 16}px ${fontStack(n.font)}`
}

function measure(n: VNode, s: string): number {
  const font = fontCss(n)
  if (textMeasurer) return textMeasurer(font, s)
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null
    } catch {
      measureCtx = null
    }
  }
  if (!measureCtx) return s.length * (n.size ?? 16) * 0.55
  measureCtx.font = font
  return measureCtx.measureText(s).width
}

export const LINE_H = 1.25

export function textLines(n: VNode): string[] {
  const raw = (n.text ?? '').split('\n')
  if (!n.fixedW) return raw
  const out: string[] = []
  for (const para of raw) {
    const words = para.split(/(\s+)/)
    let line = ''
    for (const w of words) {
      const next = line + w
      if (line && measure(n, next.trimEnd()) > n.w) {
        out.push(line.trimEnd())
        line = w.trimStart()
      } else line = next
    }
    out.push(line)
  }
  return out
}

export function layoutText(n: VNode): void {
  const lines = textLines(n)
  const size = n.size ?? 16
  if (!n.fixedW) n.w = Math.max(4, ...lines.map((l) => measure(n, l)))
  n.h = Math.max(1, lines.length) * size * LINE_H
}

// ───────────── изменение размеров ─────────────
/** Масштабирует содержимое узла (контуры, дочерние узлы) при изменении его рамки */
export function scaleInner(n: VNode, sx: number, sy: number): void {
  if (n.type === 'path') {
    for (const s of n.sub ?? []) {
      for (const p of s.pts) {
        p.x *= sx
        p.y *= sy
        if (p.hi) p.hi = { x: p.hi.x * sx, y: p.hi.y * sy }
        if (p.ho) p.ho = { x: p.ho.x * sx, y: p.ho.y * sy }
      }
    }
  }
  for (const c of n.children ?? []) {
    c.x *= sx
    c.y *= sy
    c.w *= sx
    c.h *= sy
    if (c.type === 'text') {
      c.size = Math.max(1, (c.size ?? 16) * Math.sqrt(Math.abs(sx * sy)))
      layoutText(c)
    }
    scaleInner(c, sx, sy)
  }
}

export function setSize(n: VNode, w: number, h: number): void {
  w = Math.max(0, w)
  h = Math.max(0, h)
  const sx = n.w > 1e-6 ? w / n.w : 1
  const sy = n.h > 1e-6 ? h / n.h : 1
  if (n.type === 'path' || n.type === 'group') scaleInner(n, sx, sy)
  n.w = w
  n.h = h
  if (n.type === 'text') {
    n.fixedW = true
    n.h = Math.max(1, textLines(n).length) * (n.size ?? 16) * LINE_H
  }
}

/** Меняет размер узла, оставляя на месте точку-якорь (ax, ay — доли от 0 до 1 в его рамке) */
export function resizeAround(n: VNode, ax: number, ay: number, w: number, h: number): void {
  const a = rad(n.rot)
  const c = Math.cos(a)
  const s = Math.sin(a)
  const rot = (px: number, py: number): Pt => ({ x: c * px - s * py, y: s * px + c * py })
  const cx = n.x + n.w / 2
  const cy = n.y + n.h / 2
  const r = rot(ax * n.w - n.w / 2, ay * n.h - n.h / 2)
  const px = cx + r.x
  const py = cy + r.y
  setSize(n, w, h)
  const r2 = rot(ax * n.w - n.w / 2, ay * n.h - n.h / 2)
  n.x = px - r2.x - n.w / 2
  n.y = py - r2.y - n.h / 2
}

/** Перепривязывает рамку узла к локальной рамке b, сдвигая содержимое так, чтобы мировое положение не менялось */
export function reboxNode(n: VNode, b: Box, shift: (dx: number, dy: number) => void): void {
  if (Math.abs(b.x) < 1e-9 && Math.abs(b.y) < 1e-9 && Math.abs(b.w - n.w) < 1e-9 && Math.abs(b.h - n.h) < 1e-9) return
  const a = rad(n.rot)
  const c = Math.cos(a)
  const s = Math.sin(a)
  const vx = b.x + b.w / 2 - n.w / 2
  const vy = b.y + b.h / 2 - n.h / 2
  n.x = n.x + n.w / 2 - b.w / 2 + (c * vx - s * vy)
  n.y = n.y + n.h / 2 - b.h / 2 + (s * vx + c * vy)
  shift(-b.x, -b.y)
  n.w = b.w
  n.h = b.h
}

export function normalizePath(n: VNode): void {
  const subs = n.sub ?? []
  if (!subs.length) return
  reboxNode(n, subBounds(subs), (dx, dy) => {
    for (const s of subs) {
      for (const p of s.pts) {
        p.x += dx
        p.y += dy
      }
    }
  })
}

export function childrenBox(n: VNode): Box | null {
  return unionBox((n.children ?? []).map((c) => boxOfPts(boxCorners({ x: 0, y: 0, w: c.w, h: c.h }).map((p) => apply(localMat(c), p)))))
}

export function refitGroup(n: VNode): void {
  if (n.type !== 'group' || !n.children?.length) return
  const b = childrenBox(n)
  if (!b) return
  reboxNode(n, b, (dx, dy) => {
    for (const c of n.children ?? []) {
      c.x += dx
      c.y += dy
    }
  })
}

/** Собирает узлы (заданные в одной системе координат) в группу */
export function makeGroup(children: VNode[], name = ''): VNode {
  const g = makeNode('group', { name, children })
  const b = childrenBox(g) ?? { x: 0, y: 0, w: 0, h: 0 }
  g.x = b.x
  g.y = b.y
  g.w = b.w
  g.h = b.h
  for (const c of children) {
    c.x -= b.x
    c.y -= b.y
  }
  return g
}
