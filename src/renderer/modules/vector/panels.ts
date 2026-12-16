import { clamp, h } from '../../core/dom'
import { icon, type IconName } from '../../core/icons'
import { t } from '../../core/i18n'
import { tip } from '../../core/tip'
import { palette } from '../excel/ui'
import { type Box, type VNode, FONTS, isContainer, norm360, resizeAround, topLevelIds } from './model'
import type { AlignKind, ArrangeKind, VState } from './state'

export interface PanelHost {
  changed(): void
  context(x: number, y: number): void
}

const TYPE_ICON: Record<VNode['type'], IconName> = {
  frame: 'frame',
  group: 'layers',
  rect: 'square',
  ellipse: 'circle',
  path: 'spline',
  text: 'type',
  image: 'image'
}

// ───────────── слои ─────────────
export class LayersPanel {
  readonly root: HTMLElement
  private list: HTMLElement
  private collapsed = new Set<string>()
  private raf = 0
  private dragId: string | null = null
  private renaming = false
  private off: () => void

  constructor(
    private state: VState,
    private host: PanelHost
  ) {
    this.list = h('div', { class: 'vec-layers-list' })
    this.root = h('div', { class: 'vec-layers' }, h('div', { class: 'vec-panel-title' }, h('span', { 'data-i18n': 'vec.layers' }, t('vec.layers'))), this.list)
    this.off = state.on((e) => {
      if (e !== 'commit') this.schedule()
    })
    this.root.addEventListener('contextmenu', (e) => {
      const row = (e.target as Element).closest('.vec-layer') as HTMLElement | null
      e.preventDefault()
      if (row && !state.sel.includes(row.dataset.id!)) state.setSel([row.dataset.id!])
      host.context(e.clientX, e.clientY)
    })
    this.render()
  }

  destroy(): void {
    this.off()
    cancelAnimationFrame(this.raf)
  }

  retitle(): void {
    const el = this.root.querySelector('[data-i18n]')
    if (el) el.textContent = t('vec.layers')
    this.render()
  }

  private schedule(): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      this.render()
    })
  }

  private render(): void {
    if (this.renaming) return
    const rows: HTMLElement[] = []
    const walk = (nodes: VNode[], depth: number): void => {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i]
        rows.push(this.row(n, depth))
        if (isContainer(n) && !this.collapsed.has(n.id) && n.children?.length) walk(n.children, depth + 1)
      }
    }
    walk(this.state.doc.nodes, 0)
    if (!rows.length) rows.push(h('div', { class: 'vec-layers-empty' }, t('vec.layers.empty')))
    this.list.replaceChildren(...rows)
  }

  private row(n: VNode, depth: number): HTMLElement {
    const st = this.state
    const sel = st.sel.includes(n.id)
    const container = isContainer(n)
    const chev = container
      ? h('button', {
          class: `vec-chev ${this.collapsed.has(n.id) ? '' : 'open'}`,
          html: icon('right', 12),
          onclick: (e: Event) => {
            e.stopPropagation()
            if (this.collapsed.has(n.id)) this.collapsed.delete(n.id)
            else this.collapsed.add(n.id)
            this.render()
          }
        })
      : h('span', { class: 'vec-chev none' })
    const name = h('span', { class: 'vec-layer-name' }, n.name || t(`vec.name.${n.type}`))
    const eye = h('button', {
      class: `vec-layer-btn ${n.visible ? 'idle' : 'on'}`,
      html: icon(n.visible ? 'eye' : 'eyeOff', 14),
      onclick: (e: Event) => {
        e.stopPropagation()
        st.patch([n.id], { visible: !n.visible })
        st.commit()
        this.host.changed()
      }
    })
    tip(eye, n.visible ? 'vec.hide' : 'vec.show')
    const lock = h('button', {
      class: `vec-layer-btn ${n.locked ? 'on' : 'idle'}`,
      html: icon(n.locked ? 'lock' : 'unlock', 14),
      onclick: (e: Event) => {
        e.stopPropagation()
        st.patch([n.id], { locked: !n.locked })
        st.commit()
        this.host.changed()
      }
    })
    tip(lock, n.locked ? 'vec.unlock' : 'vec.lock')
    const row = h(
      'div',
      {
        class: `vec-layer ${sel ? 'sel' : ''} ${n.visible ? '' : 'hidden'}`,
        style: `padding-left:${6 + depth * 14}px`,
        draggable: true,
        dataset: { id: n.id }
      },
      chev,
      h('span', { class: 'vec-layer-icon', html: icon(TYPE_ICON[n.type], 14) }),
      name,
      h('span', { class: 'grow' }),
      lock,
      eye
    )
    row.addEventListener('click', (e) => {
      if (e.shiftKey || e.ctrlKey || e.metaKey) st.toggleSel(n.id)
      else st.setSel([n.id])
    })
    name.addEventListener('dblclick', (e) => {
      e.stopPropagation()
      const input = h('input', { class: 'vec-rename', value: n.name }) as HTMLInputElement
      name.replaceWith(input)
      this.renaming = true
      input.focus()
      input.select()
      let done = false
      const finish = (ok: boolean): void => {
        if (done) return
        done = true
        this.renaming = false
        if (ok && input.value.trim()) st.renameNode(n.id, input.value.trim())
        this.host.changed()
        this.render()
      }
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation()
        if (ev.key === 'Enter') finish(true)
        else if (ev.key === 'Escape') finish(false)
      })
      input.addEventListener('blur', () => finish(true))
    })
    row.addEventListener('dragstart', (e) => {
      this.dragId = n.id
      e.dataTransfer?.setData('text/plain', n.id)
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    })
    row.addEventListener('dragend', () => {
      this.dragId = null
      this.clearMarks()
    })
    row.addEventListener('dragover', (e) => {
      if (!this.dragId || this.dragId === n.id) return
      e.preventDefault()
      this.clearMarks()
      row.classList.add(this.dropPos(e, row, n))
    })
    row.addEventListener('dragleave', () => this.clearMarks())
    row.addEventListener('drop', (e) => {
      e.preventDefault()
      const id = this.dragId
      const pos = this.dropPos(e, row, n)
      this.clearMarks()
      if (id && id !== n.id) this.dropOn(id, n, pos)
    })
    return row
  }

  private dropPos(e: DragEvent, row: HTMLElement, n: VNode): 'drop-above' | 'drop-below' | 'drop-in' {
    const r = row.getBoundingClientRect()
    const y = (e.clientY - r.top) / r.height
    if (isContainer(n) && y > 0.28 && y < 0.72) return 'drop-in'
    return y < 0.5 ? 'drop-above' : 'drop-below'
  }

  private clearMarks(): void {
    this.list.querySelectorAll('.drop-above,.drop-below,.drop-in').forEach((el) => el.classList.remove('drop-above', 'drop-below', 'drop-in'))
  }

  private dropOn(id: string, target: VNode, pos: string): void {
    const st = this.state
    const f = st.idx.get(target.id)
    const moving = st.idx.get(id)
    if (!f || !moving) return
    if (pos === 'drop-in') st.reparent(id, target.id)
    else {
      const parentId = f.parent?.id ?? null
      let i = f.list.indexOf(target)
      if (moving.list === f.list && moving.list.indexOf(moving.node) < i) i--
      st.reparent(id, parentId, pos === 'drop-above' ? i + 1 : i)
    }
    st.commit()
    this.host.changed()
  }
}

// ───────────── свойства ─────────────
interface NumField {
  el: HTMLElement
  input: HTMLInputElement
  set(v: number | null, enabled?: boolean): void
}

function fmt(v: number): string {
  return String(Math.round(v * 100) / 100)
}

export class PropsPanel {
  readonly root: HTMLElement
  private body: HTMLElement
  private raf = 0
  private off: () => void
  private lockRatio = false
  private fields: Record<string, NumField> = {}
  private sections: Record<string, HTMLElement> = {}
  private fillSw!: HTMLButtonElement
  private fillHex!: HTMLInputElement
  private fillBtn!: HTMLButtonElement
  private strokeSw!: HTMLButtonElement
  private strokeHex!: HTMLInputElement
  private strokeBtn!: HTMLButtonElement
  private dashSel!: HTMLSelectElement
  private fontSel!: HTMLSelectElement
  private btns: Record<string, HTMLButtonElement> = {}
  private lockBtn!: HTMLButtonElement
  private clipBox!: HTMLInputElement
  private fillLabel!: HTMLElement

  constructor(
    private state: VState,
    private host: PanelHost
  ) {
    this.body = h('div', { class: 'vec-props-body' })
    this.root = h('div', { class: 'vec-props' }, this.body)
    this.build()
    this.off = state.on((e) => {
      if (e !== 'commit') this.schedule()
    })
    this.refresh()
  }

  destroy(): void {
    this.off()
    cancelAnimationFrame(this.raf)
  }

  rebuild(): void {
    this.fields = {}
    this.btns = {}
    this.body.replaceChildren()
    this.build()
    this.refresh()
  }

  private schedule(): void {
    if (this.raf) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      this.refresh()
    })
  }

  private targets(): VNode[] {
    const st = this.state
    return topLevelIds(st.idx, st.sel)
      .map((id) => st.node(id))
      .filter((n): n is VNode => !!n)
  }

  /** Узлы, к которым применяется цвет: группы раскрываются до вложенных фигур */
  private paintTargets(): VNode[] {
    const out: VNode[] = []
    const walk = (n: VNode): void => {
      if (n.type === 'group') n.children?.forEach(walk)
      else out.push(n)
    }
    this.targets().forEach(walk)
    return out
  }

  private apply(patch: Partial<VNode>, nodes = this.targets()): void {
    if (!nodes.length) return
    this.state.patch(
      nodes.map((n) => n.id),
      patch
    )
    this.state.commit()
    this.host.changed()
  }

  private section(key: string, title: string, ...kids: (HTMLElement | null)[]): HTMLElement {
    const el = h('div', { class: 'vec-sec' }, title ? h('div', { class: 'vec-sec-title' }, title) : null, ...kids)
    this.sections[key] = el
    return el
  }

  private num(key: string, label: string, onCommit: (v: number) => void, o: { min?: number; max?: number; step?: number; unit?: string } = {}): NumField {
    const input = h('input', { class: 'vec-num', type: 'text', inputMode: 'decimal', spellcheck: false }) as HTMLInputElement
    const commit = (): void => {
      const v = parseFloat(input.value.replace(',', '.'))
      if (!Number.isFinite(v)) {
        this.refresh()
        return
      }
      onCommit(clamp(v, o.min ?? -1e6, o.max ?? 1e6))
    }
    input.addEventListener('change', commit)
    input.addEventListener('focus', () => input.select())
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') {
        input.blur()
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const cur = parseFloat(input.value.replace(',', '.'))
        if (!Number.isFinite(cur)) return
        const d = (o.step ?? 1) * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1)
        input.value = fmt(cur + d)
        commit()
      }
    })
    const el = h('label', { class: 'vec-field' }, h('span', { class: 'vec-flabel' }, label), input, o.unit ? h('span', { class: 'vec-unit' }, o.unit) : null)
    const f: NumField = {
      el,
      input,
      set: (v, enabled = true) => {
        input.disabled = !enabled
        if (document.activeElement !== input) input.value = v === null ? '' : fmt(v)
        if (v === null) input.placeholder = enabled ? '—' : ''
      }
    }
    this.fields[key] = f
    return f
  }

  private ibtn(key: string, ic: IconName, nameKey: string, descKey: string | undefined, onclick: () => void): HTMLButtonElement {
    const b = h('button', { class: 'tb-btn icon vec-ibtn', html: icon(ic, 16), onclick }) as HTMLButtonElement
    tip(b, nameKey, descKey)
    this.btns[key] = b
    return b
  }

  private colorRow(kind: 'fill' | 'stroke'): { sw: HTMLButtonElement; hex: HTMLInputElement; btn: HTMLButtonElement; row: HTMLElement } {
    const sw = h('button', { class: 'vec-sw', onclick: () => this.pickColor(kind, sw) }) as HTMLButtonElement
    const hex = h('input', { class: 'vec-hex', type: 'text', spellcheck: false, maxLength: 9 }) as HTMLInputElement
    hex.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') hex.blur()
    })
    hex.addEventListener('focus', () => hex.select())
    hex.addEventListener('change', () => {
      let v = hex.value.trim()
      if (/^[0-9a-f]{3,8}$/i.test(v)) v = `#${v}`
      if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) this.setColor(kind, v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}` : v.toLowerCase())
      else this.refresh()
    })
    const btn = h('button', { class: 'tb-btn icon vec-ibtn', onclick: () => this.toggleColor(kind) }) as HTMLButtonElement
    return { sw, hex, btn, row: h('div', { class: 'vec-color-row' }, sw, hex, btn) }
  }

  private pickColor(kind: 'fill' | 'stroke', anchor: HTMLElement): void {
    palette(anchor, { noneLabel: t('vec.noColor') }, (c) => this.setColor(kind, c))
  }

  private setColor(kind: 'fill' | 'stroke', c: string | null): void {
    const nodes = this.paintTargets()
    if (!nodes.length) return
    const p: Partial<VNode> = kind === 'fill' ? { fill: c } : { stroke: c }
    if (kind === 'stroke' && c) {
      const sw = nodes[0].sw
      if (!sw) p.sw = 1
    }
    this.apply(p, nodes)
  }

  private toggleColor(kind: 'fill' | 'stroke'): void {
    const nodes = this.paintTargets()
    if (!nodes.length) return
    const cur = kind === 'fill' ? nodes[0].fill : nodes[0].stroke
    this.setColor(kind, cur ? null : kind === 'fill' ? '#d9d9d9' : '#1e1e1e')
  }

  private build(): void {
    const st = this.state
    const align = (k: AlignKind, ic: IconName, nameKey: string): HTMLButtonElement =>
      this.ibtn(`align-${k}`, ic, nameKey, undefined, () => {
        st.align(k)
        st.commit()
        this.host.changed()
      })
    const alignRow = h(
      'div',
      { class: 'vec-btn-row' },
      align('left', 'alignL', 'vec.alignLeft'),
      align('hcenter', 'alignHC', 'vec.alignHCenter'),
      align('right', 'alignR', 'vec.alignRight'),
      align('top', 'alignT', 'vec.alignTop'),
      align('vcenter', 'alignVC', 'vec.alignVCenter'),
      align('bottom', 'alignB', 'vec.alignBottom'),
      this.ibtn('dist-h', 'distH', 'vec.distH', 'vec.distDesc', () => {
        st.distribute('h')
        st.commit()
        this.host.changed()
      }),
      this.ibtn('dist-v', 'distV', 'vec.distV', 'vec.distDesc', () => {
        st.distribute('v')
        st.commit()
        this.host.changed()
      })
    )

    const nodeBox = (): Box | null => st.selBox()
    const setX = (v: number): void => {
      const ts = this.targets()
      if (ts.length === 1) this.apply({ x: v })
      else {
        const b = nodeBox()
        if (b) {
          st.move(st.sel, v - b.x, 0)
          st.commit()
          this.host.changed()
        }
      }
    }
    const setY = (v: number): void => {
      const ts = this.targets()
      if (ts.length === 1) this.apply({ y: v })
      else {
        const b = nodeBox()
        if (b) {
          st.move(st.sel, 0, v - b.y)
          st.commit()
          this.host.changed()
        }
      }
    }
    const resize = (w: number | null, hh: number | null): void => {
      const n = this.targets()[0]
      if (!n || this.targets().length !== 1) return
      let nw = w ?? n.w
      let nh = hh ?? n.h
      if (this.lockRatio && n.w > 0 && n.h > 0) {
        if (w !== null) nh = (n.h * nw) / n.w
        else nw = (n.w * nh) / n.h
      }
      resizeAround(n, 0, 0, Math.max(1, nw), Math.max(1, nh))
      st.refitUp([n.id])
      st.changed()
      st.commit()
      this.host.changed()
    }
    this.lockBtn = h('button', { class: 'tb-btn icon vec-ibtn', html: icon('link', 15), onclick: () => {
      this.lockRatio = !this.lockRatio
      this.lockBtn.classList.toggle('on', this.lockRatio)
    } }) as HTMLButtonElement
    tip(this.lockBtn, 'vec.lockRatio')

    const geom = h(
      'div',
      { class: 'vec-grid' },
      this.num('x', 'X', setX, { step: 1 }).el,
      this.num('y', 'Y', setY, { step: 1 }).el,
      this.num('w', t('vec.w'), (v) => resize(v, null), { min: 1, step: 1 }).el,
      this.num('h', t('vec.h'), (v) => resize(null, v), { min: 1, step: 1 }).el,
      tip(this.num('rot', '↻', (v) => this.apply({ rot: norm360(v) }), { step: 1, unit: '°' }).el, 'vec.rotation'),
      tip(this.num('radius', 'R', (v) => this.apply({ radius: Math.max(0, v) }), { min: 0, step: 1 }).el, 'vec.radius', 'vec.radius.d')
    )
    const geomRow = h('div', { class: 'vec-geom' }, geom, this.lockBtn)

    const opacity = this.num('opacity', t('vec.opacity'), (v) => this.apply({ opacity: clamp(v, 0, 100) / 100 }), { min: 0, max: 100, step: 5, unit: '%' })
    this.clipBox = h('input', { type: 'checkbox', onchange: () => this.apply({ clip: this.clipBox.checked }) }) as HTMLInputElement
    const clipRow = h('label', { class: 'vec-check' }, this.clipBox, h('span', null, t('vec.clip')))
    clipRow.dataset.kind = 'clip'

    const fill = this.colorRow('fill')
    this.fillSw = fill.sw
    this.fillHex = fill.hex
    this.fillBtn = fill.btn
    const stroke = this.colorRow('stroke')
    this.strokeSw = stroke.sw
    this.strokeHex = stroke.hex
    this.strokeBtn = stroke.btn
    this.fillLabel = h('div', { class: 'vec-sec-title' }, t('vec.fill'))
    this.dashSel = h('select', { class: 'tb-select vec-select', onchange: () => this.apply({ dash: this.dashSel.value as VNode['dash'] }, this.paintTargets()) }, [
      h('option', { value: 'solid' }, t('vec.solid')),
      h('option', { value: 'dash' }, t('vec.dashed')),
      h('option', { value: 'dot' }, t('vec.dotted'))
    ]) as HTMLSelectElement
    const strokeW = this.num('sw', t('vec.width'), (v) => this.apply({ sw: Math.max(0, v) }, this.paintTargets()), { min: 0, max: 500, step: 1 })

    this.fontSel = h('select', { class: 'tb-select vec-select', onchange: () => this.apply({ font: this.fontSel.value }) }, FONTS.map((f) => h('option', { value: f }, f))) as HTMLSelectElement
    const toggle = (key: string, ic: IconName, nameKey: string, prop: 'bold' | 'italic'): HTMLButtonElement =>
      this.ibtn(key, ic, nameKey, undefined, () => {
        const n = this.targets()[0]
        if (n) this.apply({ [prop]: !n[prop] })
      })
    const tAlign = (a: 'left' | 'center' | 'right', ic: IconName, nameKey: string): HTMLButtonElement => this.ibtn(`talign-${a}`, ic, nameKey, undefined, () => this.apply({ align: a }))
    const textRow = h(
      'div',
      { class: 'vec-btn-row' },
      toggle('bold', 'bold', 'vec.bold', 'bold'),
      toggle('italic', 'italic', 'vec.italic', 'italic'),
      h('span', { class: 'tb-sep' }),
      tAlign('left', 'alignLeft', 'vec.textLeft'),
      tAlign('center', 'alignCenter', 'vec.textCenter'),
      tAlign('right', 'alignRight', 'vec.textRight')
    )
    const size = this.num('size', t('vec.size'), (v) => this.apply({ size: Math.max(1, v) }), { min: 1, max: 1000, step: 1 })

    const help = h(
      'div',
      { class: 'vec-help' },
      h('div', { class: 'vec-sec-title' }, t('vec.keys')),
      ...(
        [
          ['V', 'vec.tool.select'],
          ['F', 'vec.tool.frame'],
          ['R', 'vec.tool.rect'],
          ['O', 'vec.tool.ellipse'],
          ['L', 'vec.tool.line'],
          ['P', 'vec.tool.pen'],
          ['T', 'vec.tool.text'],
          ['H', 'vec.tool.hand'],
          ['Ctrl+G', 'vec.group'],
          ['Space', 'vec.keys.pan']
        ] as [string, string][]
      ).map(([k, l]) => h('div', { class: 'vec-key-row' }, h('kbd', null, k), h('span', null, t(l))))
    )

    this.body.append(
      this.section('align', t('vec.align'), alignRow),
      this.section('geom', t('vec.position'), geomRow, h('div', { class: 'vec-grid single' }, opacity.el), clipRow),
      this.section('text', t('vec.text'), this.fontSel, textRow, h('div', { class: 'vec-grid single' }, size.el)),
      this.section('fill', '', this.fillLabel, fill.row),
      this.section('stroke', t('vec.stroke'), stroke.row, h('div', { class: 'vec-grid' }, strokeW.el, this.dashSel)),
      this.section('help', '', help)
    )
  }

  private paintRow(sw: HTMLButtonElement, hex: HTMLInputElement, btn: HTMLButtonElement, color: string | null | undefined, mixed: boolean): void {
    sw.style.background = color ?? 'transparent'
    sw.classList.toggle('none', !color)
    if (document.activeElement !== hex) hex.value = mixed ? '' : color ? color.toUpperCase() : ''
    hex.placeholder = mixed ? t('vec.mixed') : color ? '' : t('vec.none')
    btn.innerHTML = icon(color ? 'minus' : 'plus', 15)
  }

  private refresh(): void {
    const ts = this.targets()
    const S = this.sections
    const show = (k: string, v: boolean): void => {
      S[k].hidden = !v
    }
    const has = ts.length > 0
    show('align', has)
    show('geom', has)
    show('help', !has)
    const paint = this.paintTargets()
    const shapeish = paint.length > 0
    show('fill', shapeish)
    show('stroke', shapeish && paint.some((n) => n.type !== 'text' && n.type !== 'image'))
    const allText = paint.length > 0 && paint.every((n) => n.type === 'text')
    show('text', allText)
    if (!has) return

    const st = this.state
    const single = ts.length === 1 ? ts[0] : null
    const b = st.selBox()
    const F = this.fields
    F.x.set(single ? single.x : b?.x ?? null)
    F.y.set(single ? single.y : b?.y ?? null)
    F.w.set(single ? single.w : b?.w ?? null, !!single)
    F.h.set(single ? single.h : b?.h ?? null, !!single)
    F.rot.set(single ? single.rot : null, !!single && single.type !== 'frame')
    const rad = ts.filter((n) => n.type === 'rect' || n.type === 'frame')
    F.radius.el.hidden = !rad.length
    F.rot.el.hidden = ts.some((n) => n.type === 'frame')
    F.radius.set(rad.length ? rad[0].radius : null, rad.length > 0)
    F.opacity.set(ts.every((n) => n.opacity === ts[0].opacity) ? ts[0].opacity * 100 : null)
    const frames = ts.filter((n) => n.type === 'frame')
    const clipRow = S.geom.querySelector('[data-kind="clip"]') as HTMLElement
    clipRow.hidden = !frames.length
    this.clipBox.checked = frames.length > 0 && frames[0].clip !== false
    this.lockBtn.disabled = !single

    for (const k of ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom']) this.btns[`align-${k}`].disabled = ts.length < 1
    this.btns['dist-h'].disabled = ts.length < 3
    this.btns['dist-v'].disabled = ts.length < 3

    if (shapeish) {
      const p0 = paint[0]
      this.fillLabel.textContent = allText ? t('vec.color') : t('vec.fill')
      this.paintRow(this.fillSw, this.fillHex, this.fillBtn, p0.fill, paint.some((n) => n.fill !== p0.fill))
      this.paintRow(this.strokeSw, this.strokeHex, this.strokeBtn, p0.stroke, paint.some((n) => n.stroke !== p0.stroke))
      F.sw.set(p0.stroke ? p0.sw : null, !!p0.stroke)
      this.dashSel.value = p0.dash
      this.dashSel.disabled = !p0.stroke
    }
    if (allText) {
      const n0 = paint[0]
      this.fontSel.value = FONTS.includes(n0.font ?? '') ? (n0.font as string) : FONTS[0]
      this.btns.bold.classList.toggle('on', !!n0.bold)
      this.btns.italic.classList.toggle('on', !!n0.italic)
      for (const a of ['left', 'center', 'right']) this.btns[`talign-${a}`].classList.toggle('on', (n0.align ?? 'left') === a)
      F.size.set(n0.size ?? 16)
    }
  }
}

export type { ArrangeKind }
