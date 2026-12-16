import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'

export interface PaginationConfig {
  /** высота области текста на странице, px */
  contentH: number
  /** (верхнее + нижнее поле + зазор между страницами), px */
  extra: number
}

export interface Spacer {
  pos: number
  height: number
  kind: 'inline' | 'block' | 'row'
  cols: number
}

export interface PaginationResult {
  spacers: Spacer[]
  pages: number
  headingPages: number[]
}

interface PagState {
  spacers: Spacer[]
  deco: DecorationSet
}

export const paginationKey = new PluginKey<PagState>('wsPagination')

const EPS = 0.75

function spacerDom(s: Spacer): HTMLElement {
  if (s.kind === 'row') {
    const tr = document.createElement('tr')
    tr.className = 'pg-spacer'
    const td = document.createElement('td')
    td.colSpan = s.cols
    td.style.cssText = `height:${s.height}px;padding:0;border:0;background:none`
    tr.append(td)
    return tr
  }
  const el = document.createElement(s.kind === 'inline' ? 'span' : 'div')
  el.className = 'pg-spacer'
  el.style.cssText = `display:block;height:${s.height}px;margin:0;padding:0`
  return el
}

function buildDeco(doc: PMNode, spacers: Spacer[]): DecorationSet {
  const decos = spacers
    .filter((s) => s.pos >= 0 && s.pos <= doc.content.size)
    .map((s) =>
      Decoration.widget(s.pos, () => spacerDom(s), {
        side: -1,
        ignoreSelection: true,
        key: `${s.kind}:${s.pos}:${Math.round(s.height * 2)}`
      })
    )
  return DecorationSet.create(doc, decos)
}

export const Pagination = Extension.create({
  name: 'wsPagination',
  addProseMirrorPlugins() {
    return [
      new Plugin<PagState>({
        key: paginationKey,
        state: {
          init: () => ({ spacers: [], deco: DecorationSet.empty }),
          apply(tr, value) {
            const meta = tr.getMeta(paginationKey) as Spacer[] | undefined
            if (meta) return { spacers: meta, deco: buildDeco(tr.doc, meta) }
            if (tr.docChanged) {
              return {
                spacers: value.spacers.map((s) => ({ ...s, pos: tr.mapping.map(s.pos, -1) })),
                deco: value.deco.map(tr.mapping, tr.doc)
              }
            }
            return value
          }
        },
        props: {
          decorations: (state) => paginationKey.getState(state)?.deco ?? null
        }
      })
    ]
  }
})

export function applySpacers(view: EditorView, spacers: Spacer[]): void {
  view.dispatch(view.state.tr.setMeta(paginationKey, spacers).setMeta('addToHistory', false))
}

export function sameSpacers(a: Spacer[], b: Spacer[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].pos !== b[i].pos || a[i].kind !== b[i].kind || Math.abs(a[i].height - b[i].height) > 0.75) return false
  }
  return true
}

// ───────────── измерение ─────────────

interface Line {
  top: number
  bottom: number
  /** экранные координаты середины строки, для posAtCoords */
  vx: number
  vy: number
}

interface Unit {
  kind: 'text' | 'block' | 'row'
  pos: number
  top: number
  bottom: number
  lines: Line[]
  heading: boolean
  pageBreak: boolean
  cols: number
}

const TEXTBLOCKS = new Set(['paragraph', 'heading'])
const CONTAINERS = new Set(['bulletList', 'orderedList', 'listItem', 'blockquote'])

function rowCols(row: PMNode): number {
  let n = 0
  row.forEach((cell) => {
    n += (cell.attrs.colspan as number) || 1
  })
  return Math.max(1, n)
}

export function paginate(view: EditorView, cfg: PaginationConfig): PaginationResult {
  const root = view.dom as HTMLElement
  const rootRect = root.getBoundingClientRect()
  const z = root.offsetWidth ? rootRect.width / root.offsetWidth : 1
  const rootTop = rootRect.top

  const spacerEls = Array.from(root.querySelectorAll<HTMLElement>('.pg-spacer')).map((el) => {
    const r = el.getBoundingClientRect()
    return { top: r.top, h: r.height }
  })
  const nat = (y: number): number => {
    let above = 0
    for (const s of spacerEls) if (s.top < y - 0.5) above += s.h
    return (y - rootTop - above) / z
  }

  const H = cfg.contentH
  const extra = cfg.extra
  const idx = (v: number): number => Math.max(0, Math.floor((v + EPS) / H))

  const units: Unit[] = []
  const range = document.createRange()

  const measureLines = (el: HTMLElement): { raw: DOMRect[] } => {
    const raw: DOMRect[] = []
    const visit = (n: Node): void => {
      if (n.nodeType === Node.TEXT_NODE) {
        range.selectNodeContents(n)
        for (const r of Array.from(range.getClientRects())) if (r.width > 0 || r.height > 0) raw.push(r)
      } else if (n.nodeType === Node.ELEMENT_NODE) {
        const e = n as HTMLElement
        if (e.classList.contains('pg-spacer')) return
        if (e.tagName === 'IMG' || e.classList.contains('fn-ref') || e.tagName === 'BR') {
          const r = e.getBoundingClientRect()
          if (r.height > 0) raw.push(r)
          return
        }
        e.childNodes.forEach(visit)
      }
    }
    el.childNodes.forEach(visit)
    return { raw }
  }

  const addText = (node: PMNode, pos: number): void => {
    const el = view.nodeDOM(pos) as HTMLElement | null
    if (!el || el.nodeType !== 1) return
    const er = el.getBoundingClientRect()
    const { raw } = measureLines(el)
    raw.sort((a, b) => a.top - b.top)
    const groups: { top: number; bottom: number; left: number }[] = []
    for (const r of raw) {
      const mid = (r.top + r.bottom) / 2
      const g = groups.find((x) => mid >= x.top - 1 && mid <= x.bottom + 1)
      if (g) {
        g.top = Math.min(g.top, r.top)
        g.bottom = Math.max(g.bottom, r.bottom)
        g.left = Math.min(g.left, r.left)
      } else groups.push({ top: r.top, bottom: r.bottom, left: r.left })
    }
    const top = nat(er.top)
    const bottom = nat(er.bottom)
    let lines: Line[]
    if (!groups.length) {
      lines = [{ top, bottom, vx: er.left + 1, vy: (er.top + er.bottom) / 2 }]
    } else {
      const tops = groups.map((g) => nat(g.top))
      const bots = groups.map((g) => nat(g.bottom))
      lines = groups.map((g, i) => ({
        top: i === 0 ? top : (bots[i - 1] + tops[i]) / 2,
        bottom: i === groups.length - 1 ? bottom : (bots[i] + tops[i + 1]) / 2,
        vx: g.left + 1,
        vy: (g.top + g.bottom) / 2
      }))
    }
    units.push({
      kind: 'text',
      pos,
      top,
      bottom,
      lines,
      heading: node.type.name === 'heading',
      pageBreak: false,
      cols: 1
    })
  }

  const addBlock = (node: PMNode, pos: number, kind: 'block' | 'row'): void => {
    const el = view.nodeDOM(pos) as HTMLElement | null
    if (!el || el.nodeType !== 1) return
    const r = el.getBoundingClientRect()
    units.push({
      kind,
      pos,
      top: nat(r.top),
      bottom: nat(r.bottom),
      lines: [],
      heading: false,
      pageBreak: node.type.name === 'pageBreak',
      cols: kind === 'row' ? rowCols(node) : 1
    })
  }

  const visit = (node: PMNode, pos: number): void => {
    const name = node.type.name
    if (TEXTBLOCKS.has(name)) addText(node, pos)
    else if (CONTAINERS.has(name)) node.forEach((child, off) => visit(child, pos + 1 + off))
    else if (name === 'table') node.forEach((row, off) => addBlock(row, pos + 1 + off, 'row'))
    else addBlock(node, pos, 'block')
  }
  view.state.doc.forEach((child, off) => visit(child, off))

  // список сносок в конце документа учитываем только при подсчёте страниц
  let tailBottom = 0
  const fn = root.querySelector<HTMLElement>('.fn-list')
  if (fn) tailBottom = nat(fn.getBoundingClientRect().bottom)

  const spacers: Spacer[] = []
  const headingPages: number[] = []
  let Pv = 0
  let Pr = 0

  const add = (u: Unit, y: number, pos: number, mode: 'push' | 'align'): void => {
    const v = y + Pv
    const k = idx(v)
    let S: number
    if (mode === 'push') {
      const vNew = (k + 1) * H
      S = vNew + (k + 1) * extra - y - Pr
      Pv += vNew - v
    } else S = v + k * extra - (y + Pr)
    if (S < 0.5) return
    Pr += S
    spacers.push({ pos, height: S, kind: u.kind === 'text' ? 'inline' : u.kind === 'row' ? 'row' : 'block', cols: u.cols })
  }

  const needAlign = (y: number): boolean => {
    const v = y + Pv
    return v + idx(v) * extra - (y + Pr) > 0.5
  }

  const lineStartPos = (l: Line): number => view.posAtCoords({ left: l.vx, top: l.vy })?.pos ?? -1

  let forceBreak = false

  for (let ui = 0; ui < units.length; ui++) {
    const u = units[ui]
    const next = units[ui + 1]
    const startPos = u.kind === 'text' ? u.pos + 1 : u.pos

    if (forceBreak) {
      forceBreak = false
      const v = u.top + Pv
      if (v - idx(v) * H > EPS) add(u, u.top, startPos, 'push')
    }

    if (u.kind !== 'text') {
      const v0 = u.top + Pv
      const k = idx(v0)
      const B = (k + 1) * H
      if (u.bottom + Pv > B + EPS && v0 - k * H > EPS && u.bottom - u.top <= H) add(u, u.top, startPos, 'push')
      else if (needAlign(u.top)) add(u, u.top, startPos, 'align')
      if (u.pageBreak) forceBreak = true
      continue
    }

    const lines = u.lines
    const n = lines.length

    // заголовок не должен оставаться последним на странице
    if (u.heading && next) {
      const v0 = u.top + Pv
      const k = idx(v0)
      const B = (k + 1) * H
      const nextEnd = next.kind === 'text' ? next.lines[Math.min(1, next.lines.length - 1)].bottom : next.bottom
      if (nextEnd + Pv > B + EPS && v0 - k * H > EPS) add(u, u.top, startPos, 'push')
    }

    let s = 0
    let first = true
    while (s < n) {
      const y = lines[s].top
      if (needAlign(y)) add(u, y, s === 0 ? startPos : lineStartPos(lines[s]), 'align')
      if (first) {
        if (u.heading) headingPages.push(idx(y + Pv) + 1)
        first = false
      }
      const k = idx(y + Pv)
      const B = (k + 1) * H
      let j = s
      while (j < n && lines[j].bottom + Pv <= B + EPS) j++
      if (j >= n) break
      let cut = j
      const atTop = y + Pv - k * H <= EPS
      if (cut - s < 2 && n - s >= 2 && !atTop) cut = s
      else if (n - cut < 2 && cut - s >= 3) cut = n - 2
      if (cut === s && atTop) cut = s + 1
      if (cut >= n) break
      const at = cut === 0 ? startPos : lineStartPos(lines[cut])
      if (at < 0) break
      add(u, lines[cut].top, at, 'push')
      s = cut
    }
  }

  const last = units[units.length - 1]
  const vEnd = Math.max(last ? last.bottom + Pv : 0, tailBottom ? tailBottom + Pv : 0)
  const pages = Math.max(1, idx(vEnd - 1) + 1)
  return { spacers, pages, headingPages }
}
