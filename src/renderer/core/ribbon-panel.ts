import { h } from './dom'
import { icon } from './icons'
import { bind } from './i18n'
import { tip } from './tip'

// Keep the first row visible. The same controls stay mounted when the pane changes width.
export function compactPanel(panel: HTMLElement): () => void {
  const items = h('div', { class: 'ribbon-items' }, ...Array.from(panel.children))
  const more = h('button', { class: 'tb-btn icon ribbon-more', 'aria-expanded': 'false' },
    h('span', { html: icon('moreH', 18) }), bind(h('span', { class: 'tool-name' }), 'common.moreTools'),
    h('span', { html: icon('up', 16) }), bind(h('span', { class: 'tool-name' }), 'common.lessTools'))
  panel.append(h('div', { class: 'ribbon-clip' }, items), more)
  let expanded = false
  function layout(): void {
    if (!items.offsetWidth) return
    const wrapped = items.offsetHeight > 36
    more.style.visibility = wrapped ? 'visible' : 'hidden'
    more.setAttribute('aria-expanded', String(expanded))
    tip(more, expanded ? 'common.lessTools' : 'common.moreTools')
    panel.classList.toggle('expanded', expanded)
    const controls = Array.from(items.children) as HTMLElement[]
    const hidden = controls.map((item) => item.offsetTop + item.offsetHeight > 36)
    controls.forEach((item, index) => { item.inert = !expanded && hidden[index] })
  }
  more.onmousedown = (e) => e.preventDefault()
  more.onclick = () => {
    expanded = !expanded
    layout()
  }
  const observer = new ResizeObserver(layout)
  observer.observe(items)
  return () => observer.disconnect()
}
