import { h } from '../../core/dom'
import { popover } from '../../core/popover'

export const PALETTE = [
  '#000000', '#434343', '#666666', '#999999', '#cccccc', '#ffffff',
  '#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff',
  '#4a86e8', '#0000ff', '#9900ff', '#ff00ff', '#e6b8af', '#fce5cd',
  '#fff2cc', '#d9ead3', '#d0e0e3', '#c9daf8', '#cfe2f3', '#d9d2e9',
  '#ea9999', '#f9cb9c', '#ffe599', '#b6d7a8', '#a2c4c9', '#a4c2f4',
  '#9fc5e8', '#b4a7d6', '#cc4125', '#e69138', '#f1c232', '#6aa84f'
]

export function palette(anchor: HTMLElement, opts: { noneLabel: string; custom?: boolean }, pick: (c: string | null) => void): void {
  let close = (): void => {}
  const grid = h(
    'div',
    { class: 'palette' },
    PALETTE.map((c) =>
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

export function field(label: string, input: HTMLElement): HTMLElement {
  return h('div', { class: 'field' }, h('label', null, label), input)
}

export function select(options: [string, string][], value: string): HTMLSelectElement {
  const s = h('select', { class: 'input' }, options.map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement
  s.value = value
  return s
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return btoa(s)
}
