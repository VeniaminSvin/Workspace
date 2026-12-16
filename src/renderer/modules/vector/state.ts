import { t } from '../../core/i18n'
import {
  type Box,
  type Index,
  type Pt,
  type VDoc,
  type VNode,
  applyVec,
  boxOfPts,
  buildIndex,
  cloneDoc,
  cloneNode,
  inv,
  isContainer,
  layoutText,
  localMat,
  makeGroup,
  mul,
  normalizePath,
  parentWorldMat,
  refitGroup,
  setFromMat,
  topLevelIds,
  unionBox,
  worldBox,
  worldMat,
  isAncestor
} from './model'
import { docOrder } from './render'

export type StateEvent = 'doc' | 'sel' | 'commit'
export type ArrangeKind = 'front' | 'back' | 'forward' | 'backward'
export type AlignKind = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'

interface Clip {
  nodes: VNode[]
  assets: Record<string, string>
  pastes: number
}
let clip: Clip | null = null
export const hasClipboard = (): boolean => !!clip

const TEXT_KEYS = ['text', 'font', 'size', 'bold', 'italic', 'fixedW']

export class VState {
  doc: VDoc = { nodes: [], assets: {} }
  sel: string[] = []
  rev = 0
  private idxCache: Index | null = null
  private hist: string[] = []
  private pos = -1
  private listeners = new Set<(e: StateEvent) => void>()

  on(cb: (e: StateEvent) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
  private emit(e: StateEvent): void {
    for (const l of [...this.listeners]) l(e)
  }

  get idx(): Index {
    return (this.idxCache ??= buildIndex(this.doc))
  }
  node(id: string): VNode | undefined {
    return this.idx.get(id)?.node
  }
  selected(): VNode[] {
    return this.sel.map((id) => this.node(id)).filter((n): n is VNode => !!n)
  }
  topSel(): string[] {
    return topLevelIds(this.idx, this.sel)
  }
  empty(): boolean {
    return this.doc.nodes.length === 0
  }

  load(doc: VDoc): void {
    this.doc = doc
    this.sel = []
    this.idxCache = null
    this.rev++
    this.hist = [this.snapshot()]
    this.pos = 0
    this.emit('doc')
    this.emit('sel')
  }

  changed(): void {
    this.idxCache = null
    this.rev++
    this.emit('doc')
  }

  // ───────────── выделение ─────────────
  setSel(ids: string[]): void {
    const next = ids.filter((id, i) => this.idx.has(id) && ids.indexOf(id) === i)
    if (next.length === this.sel.length && next.every((id, i) => id === this.sel[i])) return
    this.sel = next
    this.emit('sel')
  }
  toggleSel(id: string): void {
    this.setSel(this.sel.includes(id) ? this.sel.filter((x) => x !== id) : [...this.sel, id])
  }
  selectAll(): void {
    this.setSel(this.doc.nodes.filter((n) => n.visible && !n.locked).map((n) => n.id))
  }

  // ───────────── история ─────────────
  private snapshot(): string {
    return JSON.stringify({ n: this.doc.nodes, s: this.sel })
  }
  commit(): void {
    const s = this.snapshot()
    if (s === this.hist[this.pos]) return
    this.hist.length = this.pos + 1
    this.hist.push(s)
    this.pos++
    if (this.hist.length > 150) {
      this.hist.shift()
      this.pos--
    }
    this.emit('commit')
  }
  get canUndo(): boolean {
    return this.pos > 0
  }
  get canRedo(): boolean {
    return this.pos < this.hist.length - 1
  }
  private restore(): void {
    const j = JSON.parse(this.hist[this.pos]) as { n: VNode[]; s: string[] }
    this.doc.nodes = j.n
    this.idxCache = null
    this.rev++
    this.sel = j.s.filter((id) => this.idx.has(id))
    this.emit('doc')
    this.emit('sel')
    this.emit('commit')
  }
  undo(): void {
    if (!this.canUndo) return
    this.pos--
    this.restore()
  }
  redo(): void {
    if (!this.canRedo) return
    this.pos++
    this.restore()
  }

  // ───────────── правка свойств ─────────────
  patch(ids: string[], p: Partial<VNode>): void {
    const touched: string[] = []
    for (const id of ids) {
      const n = this.node(id)
      if (!n) continue
      Object.assign(n, p)
      if (n.type === 'text' && (TEXT_KEYS.some((k) => k in p) || ('w' in p && n.fixedW))) layoutText(n)
      touched.push(id)
    }
    this.refitUp(touched)
    this.changed()
  }

  /** Подгоняет рамки групп-предков после изменения вложенных узлов */
  refitUp(ids: string[]): void {
    const seen = new Set<string>()
    for (const id of ids) {
      let p = this.idx.get(id)?.parent
      while (p && p.type === 'group') {
        if (!seen.has(p.id)) {
          refitGroup(p)
          seen.add(p.id)
        }
        p = this.idx.get(p.id)?.parent ?? null
      }
    }
  }

  renameNode(id: string, name: string): void {
    const n = this.node(id)
    if (n && n.name !== name) {
      n.name = name
      this.changed()
      this.commit()
    }
  }

  addAsset(dataUrl: string): string {
    const existing = Object.entries(this.doc.assets).find(([, v]) => v === dataUrl)
    if (existing) return existing[0]
    const key = `img${Object.keys(this.doc.assets).length + 1}-${Math.random().toString(36).slice(2, 6)}`
    this.doc.assets[key] = dataUrl
    return key
  }

  // ───────────── структура ─────────────
  private uniqueName(type: string): string {
    let n = 0
    for (const f of this.idx.values()) if (f.node.type === type) n++
    return `${t(`vec.name.${type}`)} ${n + 1}`
  }

  add(node: VNode, parentId: string | null = null, index?: number): VNode {
    if (!node.name) node.name = this.uniqueName(node.type)
    if (node.type === 'text') layoutText(node)
    if (node.type === 'path') normalizePath(node)
    const parent = parentId ? this.node(parentId) : null
    const list = parent?.children ?? this.doc.nodes
    list.splice(index ?? list.length, 0, node)
    this.changed()
    this.refitUp([node.id])
    return node
  }

  remove(ids: string[]): void {
    const tops = topLevelIds(this.idx, ids)
    const parents = new Set<string>()
    for (const id of tops) {
      const f = this.idx.get(id)
      if (!f) continue
      f.list.splice(f.list.indexOf(f.node), 1)
      if (f.parent) parents.add(f.parent.id)
    }
    this.idxCache = null
    for (const pid of parents) {
      const p = this.node(pid)
      if (p && p.type === 'group' && !p.children?.length) this.remove([pid])
      else if (p) this.refitUp([...(p.children ?? []).map((c) => c.id)].slice(0, 1))
    }
    this.sel = this.sel.filter((id) => this.idx.has(id))
    this.changed()
    this.emit('sel')
  }

  /** Переносит узел в другой контейнер, сохраняя его положение на холсте */
  reparent(id: string, parentId: string | null, index?: number): void {
    const f = this.idx.get(id)
    if (!f || id === parentId || (parentId && isAncestor(this.idx, id, parentId))) return
    const world = worldMat(this.idx, id)
    const oldParent = f.parent
    f.list.splice(f.list.indexOf(f.node), 1)
    this.idxCache = null
    const target = parentId ? this.node(parentId) : null
    const list = target?.children ?? this.doc.nodes
    setFromMat(f.node, mul(inv(parentId ? worldMat(this.idx, parentId) : [1, 0, 0, 1, 0, 0]), world))
    list.splice(index ?? list.length, 0, f.node)
    this.changed()
    this.refitUp([id])
    if (oldParent?.type === 'group') {
      if (!oldParent.children?.length) this.remove([oldParent.id])
      else refitGroup(oldParent)
    }
    this.changed()
  }

  /** Сдвиг в мировых координатах */
  move(ids: string[], dx: number, dy: number): void {
    for (const id of topLevelIds(this.idx, ids)) {
      const n = this.node(id)
      if (!n) continue
      const d = applyVec(inv(parentWorldMat(this.idx, id)), { x: dx, y: dy })
      n.x += d.x
      n.y += d.y
    }
    this.refitUp(ids)
    this.changed()
  }

  duplicate(offset = 16): string[] {
    const out: string[] = []
    for (const id of this.topSel()) {
      const f = this.idx.get(id)
      if (!f) continue
      const c = cloneNode(f.node, true)
      c.x += offset
      c.y += offset
      c.name = f.node.name
      f.list.splice(f.list.indexOf(f.node) + 1, 0, c)
      this.idxCache = null
      out.push(c.id)
    }
    this.changed()
    this.setSel(out)
    return out
  }

  group(): string | null {
    const tops = this.topSel()
    if (!tops.length) return null
    const order = docOrder(this.doc)
    tops.sort((a, b) => order.indexOf(a) - order.indexOf(b))
    const last = this.idx.get(tops[tops.length - 1])!
    const parentId = last.parent?.id ?? null
    const keep = last.list.slice(0, last.index).filter((n) => !tops.includes(n.id)).length
    const inverse = parentId ? inv(worldMat(this.idx, parentId)) : null
    const oldParents = new Set<string>()
    const nodes: VNode[] = []
    for (const id of tops) {
      const f = this.idx.get(id)!
      const wm = worldMat(this.idx, id)
      f.list.splice(f.list.indexOf(f.node), 1)
      this.idxCache = null
      if (f.parent?.id !== parentId) {
        setFromMat(f.node, inverse ? mul(inverse, wm) : wm)
        if (f.parent) oldParents.add(f.parent.id)
      }
      nodes.push(f.node)
    }
    this.idxCache = null
    const list = parentId ? this.node(parentId)!.children! : this.doc.nodes
    const g = makeGroup(nodes)
    g.name = this.uniqueName('group')
    list.splice(Math.min(keep, list.length), 0, g)
    this.idxCache = null
    for (const pid of oldParents) {
      const p = this.node(pid)
      if (p?.type === 'group' && !p.children?.length) this.remove([pid])
    }
    this.refitUp([g.id])
    this.changed()
    this.setSel([g.id])
    return g.id
  }

  ungroup(): void {
    const out: string[] = []
    for (const id of this.topSel()) {
      const f = this.idx.get(id)
      if (!f || f.node.type !== 'group') {
        out.push(id)
        continue
      }
      const g = f.node
      const gm = localMat(g)
      const kids = g.children ?? []
      for (const c of kids) {
        setFromMat(c, mul(gm, localMat(c)))
        c.opacity *= g.opacity
        out.push(c.id)
      }
      f.list.splice(f.list.indexOf(g), 1, ...kids)
      this.idxCache = null
    }
    this.changed()
    this.setSel(out)
  }

  arrange(kind: ArrangeKind): void {
    const tops = new Set(this.topSel())
    const lists = new Set<VNode[]>()
    for (const id of tops) {
      const f = this.idx.get(id)
      if (f) lists.add(f.list)
    }
    for (const list of lists) {
      const picked = list.filter((n) => tops.has(n.id))
      const rest = list.filter((n) => !tops.has(n.id))
      let next: VNode[]
      if (kind === 'front') next = [...rest, ...picked]
      else if (kind === 'back') next = [...picked, ...rest]
      else {
        next = [...list]
        const step = kind === 'forward' ? 1 : -1
        const order = kind === 'forward' ? [...picked].reverse() : picked
        for (const n of order) {
          const i = next.indexOf(n)
          const j = i + step
          if (j < 0 || j >= next.length || tops.has(next[j].id)) continue
          ;[next[i], next[j]] = [next[j], next[i]]
        }
      }
      list.splice(0, list.length, ...next)
    }
    this.changed()
  }

  selBox(): Box | null {
    return unionBox(this.topSel().map((id) => worldBox(this.idx, id)))
  }

  align(kind: AlignKind): void {
    const tops = this.topSel()
    if (!tops.length) return
    let target: Box | null
    if (tops.length > 1) target = unionBox(tops.map((id) => worldBox(this.idx, id)))
    else {
      const p = this.idx.get(tops[0])?.parent
      target = p ? worldBox(this.idx, p.id) : null
    }
    if (!target) return
    for (const id of tops) {
      const b = worldBox(this.idx, id)
      let dx = 0
      let dy = 0
      if (kind === 'left') dx = target.x - b.x
      else if (kind === 'right') dx = target.x + target.w - (b.x + b.w)
      else if (kind === 'hcenter') dx = target.x + target.w / 2 - (b.x + b.w / 2)
      else if (kind === 'top') dy = target.y - b.y
      else if (kind === 'bottom') dy = target.y + target.h - (b.y + b.h)
      else dy = target.y + target.h / 2 - (b.y + b.h / 2)
      this.move([id], dx, dy)
    }
  }

  distribute(axis: 'h' | 'v'): void {
    const tops = this.topSel()
    if (tops.length < 3) return
    const items = tops.map((id) => ({ id, b: worldBox(this.idx, id) }))
    const pos = (b: Box): number => (axis === 'h' ? b.x : b.y)
    const len = (b: Box): number => (axis === 'h' ? b.w : b.h)
    items.sort((a, b) => pos(a.b) - pos(b.b))
    const first = items[0].b
    const last = items[items.length - 1].b
    const total = pos(last) + len(last) - pos(first)
    const gap = (total - items.reduce((s, i) => s + len(i.b), 0)) / (items.length - 1)
    let cursor = pos(first) + len(first) + gap
    for (const it of items.slice(1, -1)) {
      const d = cursor - pos(it.b)
      this.move([it.id], axis === 'h' ? d : 0, axis === 'v' ? d : 0)
      cursor += len(it.b) + gap
    }
  }

  // ───────────── буфер обмена ─────────────
  copy(): boolean {
    const tops = this.topSel()
    if (!tops.length) return false
    const order = docOrder(this.doc)
    tops.sort((a, b) => order.indexOf(a) - order.indexOf(b))
    const nodes = tops.map((id) => {
      const c = cloneNode(this.node(id)!)
      setFromMat(c, worldMat(this.idx, id))
      return c
    })
    const assets: Record<string, string> = {}
    const collect = (n: VNode): void => {
      if (n.type === 'image' && n.href && this.doc.assets[n.href]) assets[n.href] = this.doc.assets[n.href]
      n.children?.forEach(collect)
    }
    nodes.forEach(collect)
    clip = { nodes, assets, pastes: 0 }
    return true
  }

  cut(): void {
    if (this.copy()) {
      this.remove(this.sel)
      this.commit()
    }
  }

  paste(): string[] {
    if (!clip) return []
    clip.pastes++
    const into = this.sel.length === 1 && this.node(this.sel[0])?.type === 'frame' ? this.sel[0] : null
    const inv0 = into ? inv(worldMat(this.idx, into)) : null
    const added: string[] = []
    const off = 16 * clip.pastes
    Object.assign(this.doc.assets, clip.assets)
    for (const src of clip.nodes) {
      const c = cloneNode(src, true)
      c.x += off
      c.y += off
      if (inv0) setFromMat(c, mul(inv0, localMat(c)))
      this.add(c, into)
      added.push(c.id)
    }
    this.setSel(added)
    return added
  }

  /** Мировая рамка выделения для верхнего узла */
  boxOf(id: string): Box {
    return worldBox(this.idx, id)
  }
  corners(id: string): Pt[] {
    const f = this.idx.get(id)
    if (!f) return []
    const m = worldMat(this.idx, id)
    return [
      { x: 0, y: 0 },
      { x: f.node.w, y: 0 },
      { x: f.node.w, y: f.node.h },
      { x: 0, y: f.node.h }
    ].map((p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] }))
  }
  contentBox(): Box | null {
    return unionBox(this.doc.nodes.filter((n) => n.visible).map((n) => boxOfPts(this.corners(n.id))))
  }

  static fromJson(json: string): VState {
    const s = new VState()
    s.load(cloneDoc(JSON.parse(json) as VDoc))
    return s
  }
}

export { isContainer }
