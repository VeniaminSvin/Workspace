import { h } from '../../core/dom'
import { t } from '../../core/i18n'
import { modal } from '../../core/modal'
import { popover } from '../../core/popover'
import { COLORS, PAGE_SIZES, type HeaderFooter, type Margins, type PageSetup, type PageSizeName } from './model'

export function palette(anchor: HTMLElement, colors: string[], opts: { noneLabel: string; custom?: boolean }, pick: (c: string | null) => void): void {
  let close = (): void => {}
  const grid = h(
    'div',
    { class: 'palette' },
    colors.map((c) =>
      h('button', {
        class: 'sw',
        style: `background:${c}`,
        title: c,
        onmousedown: (e: Event) => e.preventDefault(),
        onclick: () => {
          close()
          pick(c)
        }
      })
    )
  )
  const none = h('button', { class: 'btn', onmousedown: (e: Event) => e.preventDefault(), onclick: () => { close(); pick(null) } }, opts.noneLabel)
  const foot = h('div', { class: 'palette-foot' }, none)
  if (opts.custom !== false) {
    const input = h('input', { type: 'color', value: '#2563eb' })
    input.addEventListener('change', () => {
      close()
      pick(input.value)
    })
    foot.append(input)
  }
  close = popover(anchor, h('div', null, grid, foot))
}

export function gridPicker(anchor: HTMLElement, cols: number, rows: number, pick: (c: number, r: number) => void): void {
  let close = (): void => {}
  const label = h('div', { class: 'grid-label' }, `${t('word.table.size', { c: 1, r: 1 })}`)
  const cells: HTMLElement[] = []
  const grid = h('div', { class: 'grid-pick' })
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = h('i', {
        onmouseenter: () => {
          cells.forEach((x, i) => x.classList.toggle('on', i % cols <= c && Math.floor(i / cols) <= r))
          label.textContent = t('word.table.size', { c: c + 1, r: r + 1 })
        },
        onclick: () => {
          close()
          pick(c + 1, r + 1)
        }
      })
      cells.push(cell)
      grid.append(cell)
    }
  }
  close = popover(anchor, h('div', null, grid, label))
}

function num(value: number, step = 1, min = 0, max = 500): HTMLInputElement {
  return h('input', { class: 'input', type: 'number', value: String(value), step: String(step), min: String(min), max: String(max) })
}

function field(label: string, input: HTMLElement, full = false): HTMLElement {
  return h('div', { class: `field ${full ? 'full' : ''}` }, h('label', null, label), input)
}

export async function pageSetupDialog(setup: PageSetup): Promise<Pick<PageSetup, 'size' | 'landscape' | 'margins'> | null> {
  const size = h(
    'select',
    { class: 'tb-select', style: 'width:100%' },
    (Object.keys(PAGE_SIZES) as PageSizeName[]).map((s) => h('option', { value: s, selected: s === setup.size }, `${s} (${PAGE_SIZES[s][0]}×${PAGE_SIZES[s][1]} ${t('word.mm')})`))
  )
  const orient = h(
    'select',
    { class: 'tb-select', style: 'width:100%' },
    h('option', { value: 'p', selected: !setup.landscape }, t('word.portrait')),
    h('option', { value: 'l', selected: setup.landscape }, t('word.landscape'))
  )
  const m = setup.margins
  const top = num(m.top, 0.5, 0, 100)
  const bottom = num(m.bottom, 0.5, 0, 100)
  const left = num(m.left, 0.5, 0, 100)
  const right = num(m.right, 0.5, 0, 100)
  const dlg = modal({
    title: t('word.pageSetup'),
    width: 460,
    body: h(
      'div',
      { class: 'form-grid' },
      field(t('word.pageSize'), size),
      field(t('word.orientation'), orient),
      field(`${t('word.margin.top')}, ${t('word.mm')}`, top),
      field(`${t('word.margin.bottom')}, ${t('word.mm')}`, bottom),
      field(`${t('word.margin.left')}, ${t('word.mm')}`, left),
      field(`${t('word.margin.right')}, ${t('word.mm')}`, right)
    ),
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: t('common.apply'), primary: true }
    ]
  })
  if ((await dlg.result) !== 'ok') return null
  const v = (i: HTMLInputElement): number => Math.max(0, Math.min(100, parseFloat(i.value) || 0))
  const margins: Margins = { top: v(top), bottom: v(bottom), left: v(left), right: v(right) }
  return { size: size.value as PageSizeName, landscape: orient.value === 'l', margins }
}

export async function headerFooterDialog(setup: PageSetup): Promise<{ header: HeaderFooter; footer: HeaderFooter } | null> {
  const inputs = (hf: HeaderFooter): HTMLInputElement[] =>
    (['left', 'center', 'right'] as const).map((k) => h('input', { class: 'input', type: 'text', value: hf[k], placeholder: t(`word.hf.${k}`) }))
  const head = inputs(setup.header)
  const foot = inputs(setup.footer)
  const preset = h(
    'select',
    { class: 'tb-select' },
    h('option', { value: '' }, t('word.pn.keep')),
    h('option', { value: 'none' }, t('word.pn.none')),
    h('option', { value: 'left' }, t('word.pn.left')),
    h('option', { value: 'center' }, t('word.pn.center')),
    h('option', { value: 'right' }, t('word.pn.right'))
  )
  preset.addEventListener('change', () => {
    const idx = ['left', 'center', 'right'].indexOf(preset.value)
    foot.forEach((i, k) => {
      i.value = i.value.replace(/\{pages?\}/g, '').trim()
      if (preset.value && k === idx) i.value = '{page}'
    })
  })
  const dlg = modal({
    title: t('word.headerFooter'),
    width: 640,
    body: h(
      'div',
      null,
      h(
        'div',
        { class: 'hf-grid' },
        h('span'),
        h('span', { class: 'lbl' }, t('word.hf.left')),
        h('span', { class: 'lbl' }, t('word.hf.center')),
        h('span', { class: 'lbl' }, t('word.hf.right')),
        h('span', { class: 'lbl' }, t('word.header')),
        ...head,
        h('span', { class: 'lbl' }, t('word.footer')),
        ...foot
      ),
      h('div', { class: 'field', style: 'margin-top:14px;max-width:260px' }, h('label', null, t('word.pn.title')), preset),
      h('div', { class: 'hf-hint' }, t('word.hf.hint'))
    ),
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: t('common.apply'), primary: true }
    ]
  })
  if ((await dlg.result) !== 'ok') return null
  const read = (a: HTMLInputElement[]): HeaderFooter => ({ left: a[0].value, center: a[1].value, right: a[2].value })
  return { header: read(head), footer: read(foot) }
}

export async function linkDialog(href: string): Promise<{ href: string } | 'remove' | null> {
  const input = h('input', { class: 'input', type: 'text', value: href, placeholder: 'https://' })
  const buttons = [{ key: 'cancel', label: t('common.cancel') }]
  if (href) buttons.push({ key: 'remove', label: t('word.link.remove') })
  buttons.push({ key: 'ok', label: t('common.apply') })
  const dlg = modal({
    title: t('word.link.title'),
    width: 460,
    body: field(t('word.link.address'), input),
    buttons: buttons.map((b) => ({ ...b, primary: b.key === 'ok' }))
  })
  input.select()
  const r = await dlg.result
  if (r === 'remove') return 'remove'
  if (r !== 'ok' || !input.value.trim()) return null
  let url = input.value.trim()
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith('#')) url = /@/.test(url) && !/\s/.test(url) ? `mailto:${url}` : `https://${url}`
  return { href: url }
}

export async function footnoteDialog(text: string, canDelete: boolean): Promise<string | 'delete' | null> {
  const area = h('textarea', { class: 'input fn-edit', value: text, placeholder: t('word.fn.placeholder') })
  const buttons = [{ key: 'cancel', label: t('common.cancel') }]
  if (canDelete) buttons.push({ key: 'delete', label: t('word.fn.delete') })
  buttons.push({ key: 'ok', label: t('common.ok') })
  const dlg = modal({
    title: t('word.fn.title'),
    width: 480,
    body: field(t('word.fn.text'), area),
    buttons: buttons.map((b) => ({ ...b, primary: b.key === 'ok' }))
  })
  area.focus()
  const r = await dlg.result
  if (r === 'delete') return 'delete'
  return r === 'ok' ? area.value : null
}

export function marginPresets(): { key: string; margins: Margins }[] {
  return [
    { key: 'normal', margins: { top: 20, right: 20, bottom: 20, left: 25 } },
    { key: 'narrow', margins: { top: 12.7, right: 12.7, bottom: 12.7, left: 12.7 } },
    { key: 'moderate', margins: { top: 25.4, right: 19.1, bottom: 25.4, left: 19.1 } },
    { key: 'wide', margins: { top: 25.4, right: 50.8, bottom: 25.4, left: 50.8 } }
  ]
}

export { COLORS }
