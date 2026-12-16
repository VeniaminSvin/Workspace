// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest'
import {
  type VDoc,
  type VNode,
  apply,
  buildIndex,
  localMat,
  makeNode,
  normalizePath,
  pathD,
  resizeAround,
  setTextMeasurer,
  splitSegment,
  subBounds,
  worldBox,
  worldMat
} from '../src/renderer/modules/vector/model'
import { buildSvg } from '../src/renderer/modules/vector/render'
import { parseDoc, parsePathD, parseTransform, serializeDoc } from '../src/renderer/modules/vector/svgio'
import { VState } from '../src/renderer/modules/vector/state'

beforeAll(() => setTextMeasurer((_f, s) => s.length * 10))

const near = (a: number, b: number, eps = 1e-6): void => expect(Math.abs(a - b)).toBeLessThan(eps)

function sample(): VDoc {
  const frame = makeNode('frame', { name: 'Кадр', x: 0, y: 0, w: 400, h: 300 })
  const rect = makeNode('rect', { x: 20, y: 30, w: 100, h: 60, radius: 8, rot: 15, fill: '#ff0000', stroke: '#000000', sw: 3, dash: 'dash' })
  const text = makeNode('text', { x: 50, y: 150, text: 'Привет & <мир>\nвторая', size: 20, bold: true, align: 'center' })
  text.w = 120
  frame.children = [rect, text]
  const path = makeNode('path', {
    x: 200,
    y: 50,
    w: 80,
    h: 40,
    sub: [{ closed: true, pts: [{ x: 0, y: 0, ho: { x: 10, y: 0 } }, { x: 80, y: 0, hi: { x: -10, y: 0 } }, { x: 40, y: 40 }] }]
  })
  const img = makeNode('image', { x: 300, y: 200, w: 50, h: 50, href: 'a1' })
  const g = makeNode('group', { x: 10, y: 10, w: 20, h: 20, children: [makeNode('ellipse', { x: 0, y: 0, w: 20, h: 20 })] })
  return { nodes: [frame, path, img, g], assets: { a1: 'data:image/png;base64,iVBORw0KGgo=' } }
}

describe('path parser', () => {
  it('absolute, relative, implicit lineto and close', () => {
    const [s] = parsePathD('M10 10 20 10 20 20 Z')
    expect(s.closed).toBe(true)
    expect(s.pts.map((p) => [p.x, p.y])).toEqual([[10, 10], [20, 10], [20, 20]])
    const [r] = parsePathD('m1 1 l2 0 h3 v4 z')
    expect(r.pts.map((p) => [p.x, p.y])).toEqual([[1, 1], [3, 1], [6, 1], [6, 5]])
  })

  it('cubic, smooth, quadratic', () => {
    const [s] = parsePathD('M0 0 C0 10 10 10 10 0 S20 -10 20 0')
    expect(s.pts).toHaveLength(3)
    expect(s.pts[0].ho).toEqual({ x: 0, y: 10 })
    expect(s.pts[2].hi).toEqual({ x: 0, y: -10 })
    expect(s.pts[1].ho).toEqual({ x: 0, y: -10 })
    const [q] = parsePathD('M0 0 Q10 10 20 0')
    near(q.pts[0].ho!.x, 20 / 3)
    near(q.pts[1].hi!.x, -20 / 3)
  })

  it('arcs become curves that stay on the circle', () => {
    const [s] = parsePathD('M0 0 A10 10 0 0 1 20 0')
    const b = subBounds([s])
    near(b.x, 0, 0.1)
    near(b.w, 20, 0.1)
    near(b.h, 10, 0.2)
    const [flags] = parsePathD('M0 0a5 5 0 1120 0')
    expect(flags.pts.length).toBeGreaterThan(1)
  })

  it('multiple subpaths and keeps going after a bad token', () => {
    expect(parsePathD('M0 0 L5 5 M10 10 L20 20')).toHaveLength(2)
    expect(parsePathD('M0 0 L5 5 L x')[0].pts).toHaveLength(2)
  })
})

describe('geometry', () => {
  it('transform strings', () => {
    const m = parseTransform('translate(10 20) rotate(90)')
    const p = apply(m, { x: 1, y: 0 })
    near(p.x, 10)
    near(p.y, 21)
  })

  it('resizeAround keeps the anchor in place for rotated nodes', () => {
    const n = makeNode('rect', { x: 100, y: 100, w: 80, h: 40, rot: 30 })
    const corner = apply(localMat(n), { x: 80, y: 40 })
    resizeAround(n, 1, 1, 200, 90)
    const after = apply(localMat(n), { x: n.w, y: n.h })
    near(after.x, corner.x)
    near(after.y, corner.y)
    expect(n.w).toBe(200)
    expect(n.h).toBe(90)
  })

  it('normalizePath keeps world position when handles extend the bounds', () => {
    const n = makeNode('path', {
      x: 50,
      y: 60,
      rot: 20,
      w: 40,
      h: 40,
      sub: [{ closed: false, pts: [{ x: 0, y: 0, ho: { x: 0, y: 60 } }, { x: 40, y: 40, hi: { x: 0, y: 60 } }] }]
    })
    const world = (): { x: number; y: number }[] => n.sub![0].pts.map((p) => apply(localMat(n), p))
    const a = world()
    n.sub![0].pts[1].x = -30
    const moved = world()
    normalizePath(n)
    const b = world()
    near(b[0].x, moved[0].x)
    near(b[1].y, moved[1].y)
    expect(a[0].x).toBeCloseTo(moved[0].x)
    expect(n.w).toBeGreaterThan(0)
  })

  it('splitSegment keeps the curve shape', () => {
    const s = { closed: false, pts: [{ x: 0, y: 0, ho: { x: 0, y: 20 } }, { x: 20, y: 0, hi: { x: 0, y: 20 } }] }
    const before = subBounds([s])
    const at = splitSegment(s, 0, 0.5)
    expect(at).toBe(1)
    expect(s.pts).toHaveLength(3)
    near(s.pts[1].x, 10)
    const after = subBounds([s])
    near(before.h, after.h, 0.2)
    expect(pathD([s]).startsWith('M0 0C')).toBe(true)
  })
})

describe('svg round trip', () => {
  it('saves and restores the document losslessly', () => {
    const doc = sample()
    const text = serializeDoc(doc)
    expect(text).toContain('<svg')
    expect(text).toContain('workspace-vector')
    const back = parseDoc(text)
    expect(back.nodes).toEqual(doc.nodes)
    expect(back.assets).toEqual(doc.assets)
  })

  it('the exported svg is valid and has a viewBox around the content', () => {
    const { svg, box } = buildSvg(sample())
    const xml = new DOMParser().parseFromString(svg, 'image/svg+xml')
    expect(xml.getElementsByTagName('parsererror')).toHaveLength(0)
    expect(box.x).toBe(0)
    expect(box.w).toBeGreaterThanOrEqual(400)
    expect(svg).toContain('clip-path')
    expect(svg).toContain('stroke-dasharray')
    expect(svg).toContain('&amp;')
  })

  it('exports only the selection with parent transforms baked in', () => {
    const doc = sample()
    const idx = buildIndex(doc)
    const rect = doc.nodes[0].children![0]
    const { box } = buildSvg(doc, { ids: [rect.id], idx })
    const wb = worldBox(idx, rect.id)
    near(box.x, wb.x)
    near(box.w, wb.w)
  })

  it('imports a foreign svg: viewBox scale, groups, transforms, styles', () => {
    const doc = parseDoc(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="48" height="48">
        <g fill="none" stroke="#f00" stroke-width="2">
          <path d="M3 3h18v18H3z"/>
          <circle cx="12" cy="12" r="5" fill="rgb(0,128,255)"/>
        </g>
        <rect x="1" y="1" width="4" height="4" transform="rotate(45 3 3)" style="fill:#00ff00;opacity:.5"/>
        <text x="2" y="20" font-size="4">Hi</text>
      </svg>`
    )
    expect(doc.nodes).toHaveLength(3)
    const [group, rect, text] = doc.nodes
    expect(group.type).toBe('group')
    expect(group.children).toHaveLength(2)
    const path = group.children![0]
    expect(path.type).toBe('path')
    expect(path.stroke).toBe('#ff0000')
    expect(path.sw).toBeCloseTo(4)
    expect(path.fill).toBeNull()
    const circle = group.children![1]
    expect(circle.fill).toBe('#0080ff')
    expect(rect.type).toBe('rect')
    expect(rect.fill).toBe('#00ff00')
    expect(rect.opacity).toBeCloseTo(0.5)
    near(rect.rot, 45, 1e-6)
    expect(text.type).toBe('text')
    expect(text.text).toBe('Hi')
    expect(text.size).toBeCloseTo(8)
  })

  it('keeps inline tspans on one line and splits lines on dy', () => {
    const [a, b] = parseDoc(
      `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">
        <text x="0" y="20" font-size="10">Hello <tspan fill="red">SVG</tspan></text>
        <text x="0" y="50" font-size="10"><tspan x="0" dy="0">one</tspan><tspan x="0" dy="12">two</tspan></text>
      </svg>`
    ).nodes
    expect(a.text).toBe('Hello SVG')
    expect(b.text).toBe('one\ntwo')
  })

  it('rejects things that are not svg', () => {
    expect(() => parseDoc('<html></html>')).toThrow()
    expect(() => parseDoc('not xml at all <<<')).toThrow()
  })
})

describe('state', () => {
  const mk = (): VState => {
    const s = new VState()
    s.load({ nodes: [], assets: {} })
    return s
  }
  const add = (s: VState, o: Partial<VNode>): VNode => s.add(makeNode('rect', { w: 50, h: 50, ...o }))

  it('group and ungroup keep every shape where it was', () => {
    const s = mk()
    const a = add(s, { x: 10, y: 20, rot: 10 })
    const b = add(s, { x: 200, y: 120 })
    const before = [a, b].map((n) => worldBox(s.idx, n.id))
    s.setSel([a.id, b.id])
    const gid = s.group()!
    expect(s.doc.nodes).toHaveLength(1)
    expect(s.node(gid)!.children).toHaveLength(2)
    ;[a, b].forEach((n, i) => {
      const w = worldBox(s.idx, n.id)
      near(w.x, before[i].x)
      near(w.y, before[i].y)
    })
    s.ungroup()
    expect(s.doc.nodes).toHaveLength(2)
    ;[a, b].forEach((n, i) => {
      const w = worldBox(s.idx, n.id)
      near(w.x, before[i].x)
      near(w.w, before[i].w)
    })
  })

  it('moving a child refits its group', () => {
    const s = mk()
    const a = add(s, { x: 0, y: 0 })
    const b = add(s, { x: 100, y: 0 })
    s.setSel([a.id, b.id])
    const g = s.node(s.group()!)!
    expect(g.w).toBe(150)
    s.move([b.id], 100, 0)
    expect(g.w).toBe(250)
    near(worldBox(s.idx, a.id).x, 0)
    near(worldBox(s.idx, b.id).x, 200)
  })

  it('undo and redo', () => {
    const s = mk()
    add(s, { x: 5 })
    s.commit()
    add(s, { x: 9 })
    s.commit()
    expect(s.doc.nodes).toHaveLength(2)
    s.undo()
    expect(s.doc.nodes).toHaveLength(1)
    s.undo()
    expect(s.doc.nodes).toHaveLength(0)
    expect(s.canUndo).toBe(false)
    s.redo()
    s.redo()
    expect(s.doc.nodes).toHaveLength(2)
    expect(s.canRedo).toBe(false)
  })

  it('arrange, align and distribute', () => {
    const s = mk()
    const a = add(s, { x: 0, y: 0 })
    const b = add(s, { x: 70, y: 40 })
    const c = add(s, { x: 300, y: 10 })
    s.setSel([a.id])
    s.arrange('front')
    expect(s.doc.nodes.map((n) => n.id)).toEqual([b.id, c.id, a.id])
    s.arrange('backward')
    expect(s.doc.nodes.map((n) => n.id)).toEqual([b.id, a.id, c.id])
    s.setSel([a.id, b.id, c.id])
    s.align('left')
    expect(s.doc.nodes.every((n) => n.x === 0)).toBe(true)
    a.x = 0
    b.x = 40
    c.x = 300
    s.distribute('h')
    const gap1 = b.x - (a.x + a.w)
    const gap2 = c.x - (b.x + b.w)
    near(gap1, gap2)
  })

  it('copy, paste into a frame keeps the world position', () => {
    const s = mk()
    const frame = s.add(makeNode('frame', { x: 100, y: 100, w: 300, h: 300 }))
    const r = add(s, { x: 10, y: 10 })
    s.setSel([r.id])
    s.copy()
    s.setSel([frame.id])
    const [id] = s.paste()
    const w = worldBox(s.idx, id)
    near(w.x, 10 + 16)
    expect(s.node(frame.id)!.children).toHaveLength(1)
    near(worldMat(s.idx, id)[4], 26)
  })

  it('reparent into a frame keeps the world position', () => {
    const s = mk()
    const frame = s.add(makeNode('frame', { x: 100, y: 50, w: 300, h: 300 }))
    const r = add(s, { x: 150, y: 80, rot: 20 })
    const before = worldBox(s.idx, r.id)
    s.reparent(r.id, frame.id)
    const after = worldBox(s.idx, r.id)
    near(after.x, before.x)
    near(after.y, before.y)
    near(s.node(r.id)!.rot, 20)
    s.reparent(r.id, null)
    near(worldBox(s.idx, r.id).x, before.x)
  })

  it('text patches re-layout the box', () => {
    const s = mk()
    const t = s.add(makeNode('text', { text: 'abcd' }))
    near(t.w, 40)
    s.patch([t.id], { text: 'abcdefgh\nij' })
    near(t.w, 80)
    near(t.h, 2 * 24 * 1.25)
  })
})
