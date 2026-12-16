import { h } from './dom'
import { t, bind } from './i18n'
import { getSettings } from './state'

let tipEl: HTMLDivElement
let timer: ReturnType<typeof setTimeout> | undefined
let current: HTMLElement | null = null

// Подсказка: короткое имя всегда (с задержкой), расширенное описание — когда включён режим «Подсказки»
export function tip<E extends HTMLElement>(el: E, nameKey: string, descKey?: string, shortcut?: string): E {
  el.dataset.tipName = nameKey
  if (descKey) el.dataset.tipDesc = descKey
  if (shortcut) el.dataset.tipKeys = shortcut
  return el
}

export function setupTooltips(): void {
  tipEl = h('div', { class: 'tooltip', role: 'tooltip' })
  document.body.appendChild(tipEl)
  document.addEventListener('mouseover', (e) => {
    const target = (e.target as HTMLElement | null)?.closest?.('[data-tip-name]') as HTMLElement | null
    if (target === current) return
    hide()
    if (!target) return
    current = target
    const hints = getSettings().hints
    timer = setTimeout(() => show(target), hints ? 80 : 700)
  })
  document.addEventListener('mousedown', hide, true)
  document.addEventListener('keydown', hide, true)
  window.addEventListener('blur', hide)
}

function hide(): void {
  if (timer) clearTimeout(timer)
  timer = undefined
  current = null
  if (tipEl) tipEl.classList.remove('visible')
}

function show(el: HTMLElement): void {
  if (!el.isConnected) return
  const hints = getSettings().hints
  const name = t(el.dataset.tipName!)
  const desc = hints && el.dataset.tipDesc ? t(el.dataset.tipDesc) : ''
  const keys = el.dataset.tipKeys
  tipEl.replaceChildren(
    ...([
      h('div', { class: 'tooltip-head' }, h('span', { class: 'tooltip-name' }, name), keys ? h('kbd', null, keys) : null),
      desc ? h('div', { class: 'tooltip-desc' }, desc) : null
    ].filter(Boolean) as Node[])
  )
  tipEl.classList.toggle('rich', !!desc)
  tipEl.style.left = '0px'
  tipEl.style.top = '0px'
  tipEl.classList.add('visible')
  const r = el.getBoundingClientRect()
  const tr = tipEl.getBoundingClientRect()
  let x = r.left + r.width / 2 - tr.width / 2
  let y = r.bottom + 8
  if (y + tr.height > window.innerHeight - 8) y = r.top - tr.height - 8
  x = Math.max(8, Math.min(x, window.innerWidth - tr.width - 8))
  tipEl.style.left = `${x}px`
  tipEl.style.top = `${y}px`
}

export { bind }
