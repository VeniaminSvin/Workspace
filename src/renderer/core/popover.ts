import { h } from './dom'

let current: (() => void) | null = null

/** Всплывающая панель под элементом-якорем. Закрывается по клику вне, Esc и потере фокуса окна. */
export function popover(anchor: HTMLElement, content: HTMLElement, opts: { align?: 'left' | 'right'; className?: string } = {}): () => void {
  current?.()
  const pop = h('div', { class: `popover ${opts.className ?? ''}` }, content)
  document.body.appendChild(pop)
  const place = (): void => {
    const a = anchor.getBoundingClientRect()
    const r = pop.getBoundingClientRect()
    let left = opts.align === 'right' ? a.right - r.width : a.left
    left = Math.max(6, Math.min(left, window.innerWidth - r.width - 6))
    let top = a.bottom + 6
    if (top + r.height > window.innerHeight - 6) top = Math.max(6, a.top - r.height - 6)
    pop.style.left = `${left}px`
    pop.style.top = `${top}px`
  }
  place()
  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    pop.remove()
    document.removeEventListener('mousedown', onDown, true)
    document.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', close)
    window.removeEventListener('resize', close)
    if (current === close) current = null
  }
  const onDown = (e: MouseEvent): void => {
    if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) close()
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      close()
    }
  }
  setTimeout(() => {
    if (closed) return
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
  })
  current = close
  return close
}
