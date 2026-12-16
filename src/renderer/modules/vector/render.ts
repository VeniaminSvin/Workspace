import {
  type Box,
  type Index,
  type VDoc,
  type VNode,
  LINE_H,
  buildIndex,
  fontStack,
  isIdent,
  localMat,
  matCss,
  num,
  pathD,
  textLines,
  topLevelIds,
  unionBox,
  worldBox,
  worldMat
} from './model'

export const SVG_NS = 'http://www.w3.org/2000/svg'
const XLINK = 'http://www.w3.org/1999/xlink'
const XML_NS = 'http://www.w3.org/XML/1998/namespace'

export interface RenderOpts {
  assets: Record<string, string>
  /** режим редактора: data-id, области клика, подписи фреймов */
  editor?: boolean
  scale?: number
  /** узел с открытым текстовым редактором — его текст не рисуется */
  hideText?: string | null
}

export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | undefined | null> = {},
  ...children: (Node | null)[]
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue
    if (k === 'xlink:href') el.setAttributeNS(XLINK, k, String(v))
    else if (k === 'xml:space') el.setAttributeNS(XML_NS, k, String(v))
    else el.setAttribute(k, String(v))
  }
  for (const c of children) if (c) el.appendChild(c)
  return el
}

function paintAttrs(n: VNode): Record<string, string | number | undefined> {
  const a: Record<string, string | number | undefined> = {
    fill: n.fill ?? 'none',
    stroke: n.stroke ?? 'none'
  }
  if (n.stroke) {
    a['stroke-width'] = num(n.sw)
    a['stroke-linejoin'] = 'round'
    if (n.dash === 'dash') {
      a['stroke-dasharray'] = `${num(n.sw * 3)} ${num(n.sw * 2)}`
      a['stroke-linecap'] = 'butt'
    } else if (n.dash === 'dot') {
      a['stroke-dasharray'] = `0 ${num(Math.max(n.sw * 2, 2))}`
      a['stroke-linecap'] = 'round'
    } else a['stroke-linecap'] = 'round'
  }
  return a
}

function clampRadius(n: VNode): number {
  return Math.max(0, Math.min(n.radius || 0, n.w / 2, n.h / 2))
}

export function renderNode(n: VNode, o: RenderOpts): SVGGElement | null {
  if (!n.visible) return null
  const m = localMat(n)
  const g = svgEl('g', {
    transform: isIdent(m) ? undefined : matCss(m),
    opacity: n.opacity < 1 ? num(n.opacity) : undefined
  })
  if (o.editor) {
    g.setAttribute('data-id', n.id)
    if (n.locked) g.setAttribute('pointer-events', 'none')
  }
  const scale = o.scale ?? 1
  switch (n.type) {
    case 'rect': {
      const r = clampRadius(n)
      g.appendChild(svgEl('rect', { width: num(n.w), height: num(n.h), rx: r || undefined, ...paintAttrs(n) }))
      break
    }
    case 'ellipse':
      g.appendChild(svgEl('ellipse', { cx: num(n.w / 2), cy: num(n.h / 2), rx: num(n.w / 2), ry: num(n.h / 2), ...paintAttrs(n) }))
      break
    case 'path': {
      const d = pathD(n.sub ?? [])
      if (!d) break
      g.appendChild(svgEl('path', { d, 'fill-rule': n.evenodd ? 'evenodd' : undefined, ...paintAttrs(n) }))
      if (o.editor) {
        g.appendChild(
          svgEl('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': num(Math.max(n.sw, 10 / scale)), 'pointer-events': 'stroke', 'data-hit': '1' })
        )
      }
      break
    }
    case 'text': {
      if (o.hideText === n.id) break
      const size = n.size ?? 16
      const lh = size * LINE_H
      const align = n.align ?? 'left'
      const x = align === 'center' ? n.w / 2 : align === 'right' ? n.w : 0
      const text = svgEl('text', {
        'font-family': fontStack(n.font),
        'font-size': num(size),
        'font-weight': n.bold ? 700 : undefined,
        'font-style': n.italic ? 'italic' : undefined,
        'text-anchor': align === 'center' ? 'middle' : align === 'right' ? 'end' : undefined,
        fill: n.fill ?? 'none',
        'xml:space': 'preserve'
      })
      textLines(n).forEach((line, i) => {
        const ts = svgEl('tspan', { x: num(x), y: num(i * lh + size) })
        ts.textContent = line
        text.appendChild(ts)
      })
      g.appendChild(text)
      if (o.editor) g.appendChild(svgEl('rect', { width: num(n.w), height: num(n.h), fill: 'transparent' }))
      break
    }
    case 'image': {
      const src = o.assets[n.href ?? ''] ?? n.href ?? ''
      g.appendChild(svgEl('image', { width: num(n.w), height: num(n.h), href: src, 'xlink:href': src, preserveAspectRatio: 'none', 'data-asset': n.href }))
      break
    }
    case 'group':
      for (const c of n.children ?? []) {
        const e = renderNode(c, o)
        if (e) g.appendChild(e)
      }
      break
    case 'frame': {
      const r = clampRadius(n)
      const kids = n.clip !== false ? svgEl('g', { 'clip-path': `url(#clip-${n.id})` }) : svgEl('g')
      if (n.clip !== false) {
        g.appendChild(svgEl('defs', {}, svgEl('clipPath', { id: `clip-${n.id}` }, svgEl('rect', { width: num(n.w), height: num(n.h), rx: r || undefined }))))
      }
      g.appendChild(svgEl('rect', { width: num(n.w), height: num(n.h), rx: r || undefined, ...paintAttrs(n) }))
      for (const c of n.children ?? []) {
        const e = renderNode(c, o)
        if (e) kids.appendChild(e)
      }
      g.appendChild(kids)
      if (o.editor) {
        const label = svgEl('text', { y: num(-6 / scale), 'font-size': num(12 / scale), class: 'vec-frame-label', 'font-family': fontStack() })
        label.textContent = n.name
        g.appendChild(label)
      }
      break
    }
  }
  return g
}

/** Порядок узлов в глубину (снизу вверх по z) */
export function docOrder(doc: VDoc): string[] {
  const out: string[] = []
  const walk = (list: VNode[]): void => {
    for (const n of list) {
      out.push(n.id)
      if (n.children) walk(n.children)
    }
  }
  walk(doc.nodes)
  return out
}

export interface BuildOpts {
  ids?: string[] | null
  meta?: string
  bg?: string | null
  scale?: number
  idx?: Index
}

export function contentBox(doc: VDoc, idx: Index, ids?: string[] | null): Box {
  const list = ids?.length ? topLevelIds(idx, ids) : doc.nodes.filter((n) => n.visible).map((n) => n.id)
  const boxes = list.filter((id) => idx.get(id)?.node.visible !== false).map((id) => worldBox(idx, id))
  return unionBox(boxes) ?? { x: 0, y: 0, w: 100, h: 100 }
}

/** Собирает SVG-документ целиком или только из выбранных узлов */
export function buildSvg(doc: VDoc, o: BuildOpts = {}): { svg: string; box: Box } {
  const idx = o.idx ?? buildIndex(doc)
  const box = contentBox(doc, idx, o.ids)
  const scale = o.scale ?? 1
  const w = Math.max(1, box.w)
  const h = Math.max(1, box.h)
  const root = svgEl('svg', {
    width: num(w * scale),
    height: num(h * scale),
    viewBox: `${num(box.x)} ${num(box.y)} ${num(w)} ${num(h)}`
  })
  if (o.meta) {
    const meta = svgEl('metadata', { id: 'workspace-vector' })
    meta.textContent = o.meta
    root.appendChild(meta)
  }
  if (o.bg) root.appendChild(svgEl('rect', { x: num(box.x), y: num(box.y), width: num(w), height: num(h), fill: o.bg }))
  const ro: RenderOpts = { assets: doc.assets }
  if (o.ids?.length) {
    const order = docOrder(doc)
    const ids = topLevelIds(idx, o.ids).sort((a, b) => order.indexOf(a) - order.indexOf(b))
    for (const id of ids) {
      const f = idx.get(id)
      if (!f) continue
      const e = renderNode(f.node, ro)
      if (!e) continue
      const pm = f.parent ? worldMat(idx, f.parent.id) : null
      if (pm && !isIdent(pm)) root.appendChild(svgEl('g', { transform: matCss(pm) }, e))
      else root.appendChild(e)
    }
  } else {
    for (const n of doc.nodes) {
      const e = renderNode(n, ro)
      if (e) root.appendChild(e)
    }
  }
  return { svg: new XMLSerializer().serializeToString(root), box }
}
