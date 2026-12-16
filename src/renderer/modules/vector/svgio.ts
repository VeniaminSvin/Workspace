import {
  type Anchor,
  type Dash,
  type Mat,
  type VDoc,
  type VNode,
  type Sub,
  IDENT,
  apply,
  applyVec,
  deg,
  layoutText,
  makeGroup,
  makeNode,
  mul,
  subBounds
} from './model'
import { buildSvg } from './render'

export const META_ID = 'workspace-vector'

/** SVG-файл с вложенными метаданными: открывается любым просмотрщиком, а у нас — без потерь */
export function serializeDoc(doc: VDoc): string {
  const meta = JSON.stringify({ v: 1, nodes: doc.nodes })
  const { svg } = buildSvg(doc, { meta })
  return `<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`
}

export function parseDoc(text: string): VDoc {
  const xml = new DOMParser().parseFromString(text.replace(/^\uFEFF/, ''), 'image/svg+xml')
  const svg = xml.documentElement
  if (!svg || svg.localName !== 'svg' || xml.getElementsByTagName('parsererror').length) throw new Error('Invalid SVG')
  const meta = Array.from(svg.getElementsByTagName('metadata')).find((m) => m.getAttribute('id') === META_ID)
  if (meta?.textContent) {
    try {
      const j = JSON.parse(meta.textContent) as { v: number; nodes: VNode[] }
      if (j.v === 1 && Array.isArray(j.nodes)) {
        const assets: Record<string, string> = {}
        for (const im of Array.from(svg.getElementsByTagName('image'))) {
          const key = im.getAttribute('data-asset')
          const href = im.getAttribute('href') ?? im.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
          if (key && href) assets[key] = href
        }
        return { nodes: j.nodes, assets }
      }
    } catch {
      /* метаданные повреждены — читаем как обычный SVG */
    }
  }
  return importForeign(svg)
}

// ───────────── разбор path ─────────────
class Reader {
  i = 0
  constructor(private s: string) {}
  private skip(): void {
    while (this.i < this.s.length && /[\s,]/.test(this.s[this.i])) this.i++
  }
  more(): boolean {
    this.skip()
    return this.i < this.s.length
  }
  cmd(): string | null {
    this.skip()
    const c = this.s[this.i]
    if (c && /[a-zA-Z]/.test(c)) {
      this.i++
      return c
    }
    return null
  }
  hasNumber(): boolean {
    this.skip()
    return /[-+.\d]/.test(this.s[this.i] ?? '')
  }
  num(): number {
    this.skip()
    const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(this.s.slice(this.i))
    if (!m) throw new Error('bad path')
    this.i += m[0].length
    return parseFloat(m[0])
  }
  flag(): number {
    this.skip()
    const c = this.s[this.i++]
    if (c !== '0' && c !== '1') throw new Error('bad flag')
    return c === '1' ? 1 : 0
  }
}

function arcToCubics(x1: number, y1: number, rx: number, ry: number, phiDeg: number, fa: number, fs: number, x2: number, y2: number): number[][] {
  rx = Math.abs(rx)
  ry = Math.abs(ry)
  if (!rx || !ry || (x1 === x2 && y1 === y2)) return []
  const phi = (phiDeg * Math.PI) / 180
  const cos = Math.cos(phi)
  const sin = Math.sin(phi)
  const dx = (x1 - x2) / 2
  const dy = (y1 - y2) / 2
  const x1p = cos * dx + sin * dy
  const y1p = -sin * dx + cos * dy
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
  if (lam > 1) {
    rx *= Math.sqrt(lam)
    ry *= Math.sqrt(lam)
  }
  const sign = fa === fs ? -1 : 1
  const numr = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
  const coef = sign * Math.sqrt(Math.max(0, numr / den))
  const cxp = (coef * rx * y1p) / ry
  const cyp = (-coef * ry * x1p) / rx
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2
  const ang = (ux: number, uy: number, vx: number, vy: number): number => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
  const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
  let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
  if (!fs && dth > 0) dth -= 2 * Math.PI
  if (fs && dth < 0) dth += 2 * Math.PI
  const n = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 2) - 1e-9))
  const delta = dth / n
  const k = (4 / 3) * Math.tan(delta / 4)
  const map = (u: number, v: number): [number, number] => [cx + cos * rx * u - sin * ry * v, cy + sin * rx * u + cos * ry * v]
  const out: number[][] = []
  for (let i = 0; i < n; i++) {
    const a1 = th1 + i * delta
    const a2 = a1 + delta
    const c1 = map(Math.cos(a1) - k * Math.sin(a1), Math.sin(a1) + k * Math.cos(a1))
    const c2 = map(Math.cos(a2) + k * Math.sin(a2), Math.sin(a2) - k * Math.cos(a2))
    const p = i === n - 1 ? [x2, y2] : map(Math.cos(a2), Math.sin(a2))
    out.push([c1[0], c1[1], c2[0], c2[1], p[0], p[1]])
  }
  return out
}

export function parsePathD(d: string): Sub[] {
  const r = new Reader(d)
  const subs: Sub[] = []
  let cur: Sub | null = null
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let lastC: { x: number; y: number } | null = null
  let lastQ: { x: number; y: number } | null = null
  let cmd = ''
  const getC = (): { x: number; y: number } | null => lastC
  const getQ = (): { x: number; y: number } | null => lastQ

  const begin = (): Sub => {
    if (!cur) {
      cur = { pts: [{ x: cx, y: cy }], closed: false }
      subs.push(cur)
      sx = cx
      sy = cy
    }
    return cur
  }
  const line = (x: number, y: number): void => {
    begin().pts.push({ x, y })
    cx = x
    cy = y
  }
  const curve = (x1: number, y1: number, x2: number, y2: number, x: number, y: number): void => {
    const s = begin()
    const last = s.pts[s.pts.length - 1]
    last.ho = { x: x1 - last.x, y: y1 - last.y }
    s.pts.push({ x, y, hi: { x: x2 - x, y: y2 - y } })
    lastC = { x: x2, y: y2 }
    cx = x
    cy = y
  }

  try {
    while (r.more()) {
      const c = r.cmd()
      if (c) cmd = c
      else if (!r.hasNumber() || !cmd) break
      else if (cmd === 'M') cmd = 'L'
      else if (cmd === 'm') cmd = 'l'
      const rel = cmd === cmd.toLowerCase()
      const up = cmd.toUpperCase()
      const ox = rel ? cx : 0
      const oy = rel ? cy : 0
      if (up !== 'C' && up !== 'S') lastC = null
      switch (up) {
        case 'M': {
          const x = r.num() + ox
          const y = r.num() + oy
          cur = { pts: [{ x, y }], closed: false }
          subs.push(cur)
          cx = sx = x
          cy = sy = y
          lastC = lastQ = null
          break
        }
        case 'L':
          line(r.num() + ox, r.num() + oy)
          lastC = lastQ = null
          break
        case 'H':
          line(r.num() + ox, cy)
          lastC = lastQ = null
          break
        case 'V':
          line(cx, r.num() + oy)
          lastC = lastQ = null
          break
        case 'C': {
          const x1 = r.num() + ox
          const y1 = r.num() + oy
          const x2 = r.num() + ox
          const y2 = r.num() + oy
          curve(x1, y1, x2, y2, r.num() + ox, r.num() + oy)
          lastQ = null
          break
        }
        case 'S': {
          const pc = getC()
          const x1 = pc ? 2 * cx - pc.x : cx
          const y1 = pc ? 2 * cy - pc.y : cy
          const x2 = r.num() + ox
          const y2 = r.num() + oy
          curve(x1, y1, x2, y2, r.num() + ox, r.num() + oy)
          lastQ = null
          break
        }
        case 'Q':
        case 'T': {
          let qx: number
          let qy: number
          if (up === 'Q') {
            qx = r.num() + ox
            qy = r.num() + oy
          } else {
            const pq = getQ()
            qx = pq ? 2 * cx - pq.x : cx
            qy = pq ? 2 * cy - pq.y : cy
          }
          const x = r.num() + ox
          const y = r.num() + oy
          const p0x = cx
          const p0y = cy
          curve(p0x + (2 / 3) * (qx - p0x), p0y + (2 / 3) * (qy - p0y), x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x, y)
          lastQ = { x: qx, y: qy }
          break
        }
        case 'A': {
          const rx = r.num()
          const ry = r.num()
          const rot = r.num()
          const fa = r.flag()
          const fs = r.flag()
          const x = r.num() + ox
          const y = r.num() + oy
          const segs = arcToCubics(cx, cy, rx, ry, rot, fa, fs, x, y)
          if (!segs.length) line(x, y)
          for (const s of segs) curve(s[0], s[1], s[2], s[3], s[4], s[5])
          lastC = lastQ = null
          break
        }
        case 'Z': {
          if (cur) {
            const s: Sub = cur
            s.closed = true
            const first = s.pts[0]
            const last = s.pts[s.pts.length - 1]
            if (s.pts.length > 1 && Math.abs(first.x - last.x) < 1e-6 && Math.abs(first.y - last.y) < 1e-6) {
              if (last.hi) first.hi = last.hi
              s.pts.pop()
            }
          }
          cur = null
          cx = sx
          cy = sy
          lastC = lastQ = null
          break
        }
        default:
          return subs.filter((s) => s.pts.length > 1 || s.closed)
      }
    }
  } catch {
    /* повреждённый path: берём то, что успели разобрать */
  }
  return subs.filter((s) => s.pts.length > 1)
}

// ───────────── преобразования и стили ─────────────
export function parseTransform(str: string | null): Mat {
  let m = IDENT
  if (!str) return m
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g
  let k: RegExpExecArray | null
  while ((k = re.exec(str))) {
    const a = k[2].split(/[\s,]+/).filter(Boolean).map(Number)
    let t: Mat = IDENT
    switch (k[1]) {
      case 'matrix':
        if (a.length === 6) t = a as Mat
        break
      case 'translate':
        t = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]
        break
      case 'scale':
        t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]
        break
      case 'rotate': {
        const r = ((a[0] ?? 0) * Math.PI) / 180
        const c = Math.cos(r)
        const s = Math.sin(r)
        const cx = a[1] ?? 0
        const cy = a[2] ?? 0
        t = [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy]
        break
      }
      case 'skewX':
        t = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]
        break
      case 'skewY':
        t = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]
        break
    }
    m = mul(m, t)
  }
  return m
}

const NAMED: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  gray: '#808080',
  grey: '#808080',
  orange: '#ffa500',
  purple: '#800080',
  pink: '#ffc0cb',
  brown: '#a52a2a',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  lime: '#00ff00',
  navy: '#000080',
  teal: '#008080',
  silver: '#c0c0c0',
  maroon: '#800000',
  olive: '#808000',
  transparent: 'none'
}

const hex2 = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')

export function normColor(v: string | null | undefined, current = '#000000'): string | null {
  if (!v) return null
  v = v.trim().toLowerCase()
  if (!v || v === 'none') return null
  if (v === 'currentcolor') return current
  let m = /^#([0-9a-f]{3})$/.exec(v)
  if (m) return `#${m[1].split('').map((c) => c + c).join('')}`
  m = /^#([0-9a-f]{6})/.exec(v)
  if (m) return `#${m[1]}`
  m = /^rgba?\(([^)]+)\)/.exec(v)
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean)
    const ch = (s: string): number => (s.endsWith('%') ? (parseFloat(s) * 255) / 100 : parseFloat(s))
    return `#${hex2(ch(p[0]))}${hex2(ch(p[1]))}${hex2(ch(p[2]))}`
  }
  if (NAMED[v]) return NAMED[v] === 'none' ? null : NAMED[v]
  try {
    const ctx = document.createElement('canvas').getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#010203'
      ctx.fillStyle = v
      if (ctx.fillStyle !== '#010203') return ctx.fillStyle.startsWith('#') ? ctx.fillStyle : normColor(ctx.fillStyle)
    }
  } catch {
    /* нет canvas */
  }
  return '#000000'
}

interface St {
  fill: string | null
  stroke: string | null
  sw: number
  dash: Dash
  evenodd: boolean
  color: string
  font?: string
  size: number
  bold: boolean
  italic: boolean
  anchor: string
  fillOpacity: number
}
const BASE: St = { fill: '#000000', stroke: null, sw: 1, dash: 'solid', evenodd: false, color: '#000000', size: 16, bold: false, italic: false, anchor: 'start', fillOpacity: 1 }

function prop(el: Element, name: string): string | null {
  const style = el.getAttribute('style')
  if (style) {
    for (const part of style.split(';')) {
      const i = part.indexOf(':')
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
    }
  }
  return el.getAttribute(name)
}

const f = (v: string | null | undefined, d = 0): number => {
  const n = parseFloat(v ?? '')
  return Number.isFinite(n) ? n : d
}

function paintOf(svg: Element, v: string | null, st: St): string | null {
  if (!v) return null
  const m = /^url\(\s*#([^)\s]+)\s*\)/.exec(v.trim())
  if (m) {
    const g = svg.querySelector(`[id="${m[1]}"]`)
    const stop = g?.getElementsByTagName('stop')[0]
    return stop ? normColor(prop(stop, 'stop-color'), st.color) ?? '#808080' : '#808080'
  }
  return normColor(v, st.color)
}

function readStyle(svg: Element, el: Element, parent: St): St {
  const st = { ...parent }
  const color = prop(el, 'color')
  if (color) st.color = normColor(color) ?? st.color
  const fill = prop(el, 'fill')
  if (fill) st.fill = paintOf(svg, fill, st)
  const stroke = prop(el, 'stroke')
  if (stroke) st.stroke = paintOf(svg, stroke, st)
  const sw = prop(el, 'stroke-width')
  if (sw) st.sw = f(sw, st.sw)
  const da = prop(el, 'stroke-dasharray')
  if (da) st.dash = da === 'none' ? 'solid' : f(da.split(/[\s,]+/)[0]) <= st.sw * 1.2 ? 'dot' : 'dash'
  const fo = prop(el, 'fill-opacity')
  if (fo) st.fillOpacity = f(fo, 1)
  if (prop(el, 'fill-rule') === 'evenodd') st.evenodd = true
  const ff = prop(el, 'font-family')
  if (ff) st.font = ff.split(',')[0].replace(/['"]/g, '').trim()
  const fs = prop(el, 'font-size')
  if (fs) st.size = f(fs, st.size)
  const fw = prop(el, 'font-weight')
  if (fw) st.bold = fw === 'bold' || f(fw) >= 600
  const fst = prop(el, 'font-style')
  if (fst) st.italic = fst === 'italic' || fst === 'oblique'
  const ta = prop(el, 'text-anchor')
  if (ta) st.anchor = ta
  return st
}

function decompose(m: Mat): { sx: number; sy: number; rot: number } {
  const sx = Math.hypot(m[0], m[1])
  const sy = Math.hypot(m[2], m[3])
  return { sx, sy, rot: deg(Math.atan2(m[1], m[0])) }
}

interface Ctx {
  svg: Element
  assets: Record<string, string>
  depth: number
  imageN: number
}

function applyStyle(n: VNode, st: St, el: Element, m: Mat): void {
  const k = decompose(m)
  const scale = Math.sqrt(Math.abs(k.sx * k.sy)) || 1
  n.fill = st.fill
  n.stroke = st.stroke
  n.sw = Math.max(0, st.sw * scale)
  n.dash = st.dash
  n.evenodd = st.evenodd
  const op = f(prop(el, 'opacity'), 1)
  n.opacity = Math.max(0, Math.min(1, op * (st.stroke ? 1 : st.fillOpacity)))
  const disp = prop(el, 'display')
  if (disp === 'none' || prop(el, 'visibility') === 'hidden') n.visible = false
  const nm = el.getAttribute('id') ?? el.getAttribute('inkscape:label')
  if (nm) n.name = nm
}

function boxNode(type: 'rect' | 'ellipse' | 'image' | 'text', m: Mat, x: number, y: number, w: number, h: number): VNode {
  const k = decompose(m)
  const c = apply(m, { x: x + w / 2, y: y + h / 2 })
  const nw = w * k.sx
  const nh = h * k.sy
  return makeNode(type, { x: c.x - nw / 2, y: c.y - nh / 2, w: nw, h: nh, rot: ((k.rot % 360) + 360) % 360 })
}

function pathNode(subs: Sub[], m: Mat): VNode | null {
  const baked = subs.map((s) => ({
    closed: s.closed,
    pts: s.pts.map((p) => {
      const q = apply(m, p)
      const a: Anchor = { x: q.x, y: q.y }
      if (p.hi) a.hi = applyVec(m, p.hi)
      if (p.ho) a.ho = applyVec(m, p.ho)
      return a
    })
  }))
  if (!baked.length) return null
  const b = subBounds(baked)
  for (const s of baked) {
    for (const p of s.pts) {
      p.x -= b.x
      p.y -= b.y
    }
  }
  return makeNode('path', { x: b.x, y: b.y, w: b.w, h: b.h, sub: baked })
}

function pointsToSubs(attr: string | null, closed: boolean): Sub[] {
  const v = (attr ?? '').split(/[\s,]+/).filter(Boolean).map(Number)
  const pts: Anchor[] = []
  for (let i = 0; i + 1 < v.length; i += 2) pts.push({ x: v[i], y: v[i + 1] })
  return pts.length > 1 ? [{ pts, closed }] : []
}

function walk(ctx: Ctx, el: Element, m: Mat, parentSt: St, out: VNode[]): void {
  if (ctx.depth > 40) return
  const tag = el.localName
  if (['defs', 'clipPath', 'mask', 'symbol', 'metadata', 'title', 'desc', 'style', 'linearGradient', 'radialGradient', 'pattern', 'filter', 'marker', 'script'].includes(tag)) return
  const own = el.getAttribute('transform')
  const mm = own ? mul(m, parseTransform(own)) : m
  const st = readStyle(ctx.svg, el, parentSt)
  const finish = (n: VNode | null): void => {
    if (!n) return
    applyStyle(n, st, el, mm)
    out.push(n)
  }
  switch (tag) {
    case 'svg':
    case 'g':
    case 'a':
    case 'switch': {
      const kids: VNode[] = []
      for (const c of Array.from(el.children)) walk({ ...ctx, depth: ctx.depth + 1 }, c, tag === 'svg' && el === ctx.svg ? m : mm, st, kids)
      if (tag === 'svg' && el === ctx.svg) {
        out.push(...kids)
        break
      }
      if (kids.length === 1) out.push(kids[0])
      else if (kids.length) {
        const g = makeGroup(kids, el.getAttribute('id') ?? '')
        g.opacity = Math.max(0, Math.min(1, f(prop(el, 'opacity'), 1)))
        if (prop(el, 'display') === 'none') g.visible = false
        out.push(g)
      }
      break
    }
    case 'use': {
      const ref = (el.getAttribute('href') ?? el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '').replace(/^#/, '')
      const target = ref ? ctx.svg.querySelector(`[id="${ref}"]`) : null
      if (!target) break
      const um = mul(mm, [1, 0, 0, 1, f(el.getAttribute('x')), f(el.getAttribute('y'))])
      const kids: VNode[] = []
      walk({ ...ctx, depth: ctx.depth + 1 }, target, um, st, kids)
      out.push(...kids)
      break
    }
    case 'rect': {
      const n = boxNode('rect', mm, f(el.getAttribute('x')), f(el.getAttribute('y')), f(el.getAttribute('width')), f(el.getAttribute('height')))
      n.radius = Math.max(f(el.getAttribute('rx')), f(el.getAttribute('ry'))) * decompose(mm).sx
      finish(n)
      break
    }
    case 'circle': {
      const r = f(el.getAttribute('r'))
      finish(boxNode('ellipse', mm, f(el.getAttribute('cx')) - r, f(el.getAttribute('cy')) - r, r * 2, r * 2))
      break
    }
    case 'ellipse': {
      const rx = f(el.getAttribute('rx'))
      const ry = f(el.getAttribute('ry'))
      finish(boxNode('ellipse', mm, f(el.getAttribute('cx')) - rx, f(el.getAttribute('cy')) - ry, rx * 2, ry * 2))
      break
    }
    case 'line':
      finish(
        pathNode(
          [{ pts: [{ x: f(el.getAttribute('x1')), y: f(el.getAttribute('y1')) }, { x: f(el.getAttribute('x2')), y: f(el.getAttribute('y2')) }], closed: false }],
          mm
        )
      )
      break
    case 'polyline':
    case 'polygon':
      finish(pathNode(pointsToSubs(el.getAttribute('points'), tag === 'polygon'), mm))
      break
    case 'path':
      finish(pathNode(parsePathD(el.getAttribute('d') ?? ''), mm))
      break
    case 'image': {
      const href = el.getAttribute('href') ?? el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? ''
      if (!href) break
      const key = `img${++ctx.imageN}`
      ctx.assets[key] = href
      const n = boxNode('image', mm, f(el.getAttribute('x')), f(el.getAttribute('y')), f(el.getAttribute('width')), f(el.getAttribute('height')))
      n.href = key
      finish(n)
      break
    }
    case 'text': {
      const lines: { text: string; x: number; y: number }[] = []
      const x0 = f(el.getAttribute('x'))
      let y = f(el.getAttribute('y'))
      // tspan без смещения по y продолжает текущую строку, а не начинает новую
      const add = (text: string, x: number, newLine: boolean): void => {
        const last = lines[lines.length - 1]
        if (!newLine && last) last.text += text
        else lines.push({ text, x, y })
      }
      for (const c of Array.from(el.childNodes)) {
        if (c.nodeType === 1 && (c as Element).localName === 'tspan') {
          const ts = c as Element
          const dy = ts.hasAttribute('dy') ? f(ts.getAttribute('dy')) : 0
          const newLine = (ts.hasAttribute('y') && f(ts.getAttribute('y')) !== y) || Math.abs(dy) > 1e-6
          if (ts.hasAttribute('y')) y = f(ts.getAttribute('y'))
          y += dy
          add((ts.textContent ?? '').replace(/\s+/g, ' '), ts.hasAttribute('x') ? f(ts.getAttribute('x')) : x0, newLine)
        } else if (c.nodeType === 3 && (c.textContent ?? '').trim()) {
          add((c.textContent ?? '').replace(/\s+/g, ' '), x0, false)
        }
      }
      for (const l of lines) l.text = l.text.trim()
      const any = lines.some((l) => l.text)
      if (!any) break
      const k = decompose(mm)
      const size = st.size * k.sy
      const n = makeNode('text', {
        text: lines.map((l) => l.text).join('\n'),
        font: st.font ?? undefined,
        size,
        bold: st.bold,
        italic: st.italic,
        align: st.anchor === 'middle' ? 'center' : st.anchor === 'end' ? 'right' : 'left',
        rot: ((k.rot % 360) + 360) % 360
      })
      layoutText(n)
      const first = apply(mm, { x: lines[0].x, y: lines[0].y })
      const dx = n.align === 'center' ? n.w / 2 : n.align === 'right' ? n.w : 0
      // верхняя левая точка: базовая линия первой строки минус размер шрифта, с учётом поворота
      const a = (k.rot * Math.PI) / 180
      const ox = dx
      const oy = size
      n.x = first.x - (Math.cos(a) * ox - Math.sin(a) * oy)
      n.y = first.y - (Math.sin(a) * ox + Math.cos(a) * oy)
      applyStyle(n, st, el, mm)
      n.stroke = null
      out.push(n)
      break
    }
    default:
      for (const c of Array.from(el.children)) walk({ ...ctx, depth: ctx.depth + 1 }, c, mm, st, out)
  }
}

export function importForeign(svg: Element): VDoc {
  const doc: VDoc = { nodes: [], assets: {} }
  const ctx: Ctx = { svg, assets: doc.assets, depth: 0, imageN: 0 }
  let base = IDENT
  const vb = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number)
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) {
    const w = /%$/.test(svg.getAttribute('width') ?? '') ? 0 : f(svg.getAttribute('width'))
    const h = /%$/.test(svg.getAttribute('height') ?? '') ? 0 : f(svg.getAttribute('height'))
    const sx = w > 0 ? w / vb[2] : 1
    const sy = h > 0 ? h / vb[3] : 1
    base = [sx, 0, 0, sy, -vb[0] * sx, -vb[1] * sy]
  }
  walk(ctx, svg, base, BASE, doc.nodes)
  return doc
}
