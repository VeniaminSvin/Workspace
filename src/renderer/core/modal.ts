import { h, type Child } from './dom'
import { icon } from './icons'
import { t } from './i18n'

export interface ModalButton {
  key: string
  label: string
  primary?: boolean
  danger?: boolean
}

export interface ModalOptions {
  title: string
  body?: Child
  buttons?: ModalButton[]
  width?: number
  closeOnBackdrop?: boolean
}

export interface ModalHandle {
  el: HTMLElement
  body: HTMLElement
  close(result?: string): void
  result: Promise<string>
}

export function modal(opts: ModalOptions): ModalHandle {
  let resolve!: (v: string) => void
  const result = new Promise<string>((r) => (resolve = r))
  const prevFocus = document.activeElement as HTMLElement | null
  const body = h('div', { class: 'modal-body' }, opts.body)
  const box = h(
    'div',
    { class: 'modal', role: 'dialog', 'aria-modal': 'true', style: opts.width ? `width:${opts.width}px` : '' },
    h(
      'div',
      { class: 'modal-head' },
      h('div', { class: 'modal-title' }, opts.title),
      h('button', { class: 'icon-btn', html: icon('x'), onclick: () => close('cancel'), 'aria-label': t('common.close') })
    ),
    body,
    opts.buttons?.length
      ? h(
          'div',
          { class: 'modal-foot' },
          opts.buttons.map((b) =>
            h(
              'button',
              {
                class: `btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}`,
                dataset: { key: b.key },
                onclick: () => close(b.key)
              },
              b.label
            )
          )
        )
      : null
  )
  const backdrop = h('div', { class: 'modal-backdrop' }, box)
  let closed = false
  function close(r = 'cancel'): void {
    if (closed) return
    closed = true
    document.removeEventListener('keydown', onKey, true)
    backdrop.classList.add('closing')
    setTimeout(() => backdrop.remove(), 120)
    prevFocus?.focus?.()
    resolve(r)
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.stopPropagation()
      close('cancel')
    } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && opts.buttons) {
      const primary = opts.buttons.find((b) => b.primary)
      if (primary && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault()
        e.stopPropagation()
        close(primary.key)
      }
    }
  }
  document.addEventListener('keydown', onKey, true)
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop && opts.closeOnBackdrop !== false) close('cancel')
  })
  document.getElementById('overlay-root')!.appendChild(backdrop)
  const first = box.querySelector<HTMLElement>('input, textarea, select, .btn.primary') ?? box.querySelector<HTMLElement>('.btn')
  first?.focus()
  return { el: box, body, close, result }
}

export async function confirmDialog(opts: {
  title: string
  message: string
  confirm: string
  danger?: boolean
}): Promise<boolean> {
  const m = modal({
    title: opts.title,
    body: h('p', { class: 'modal-text' }, opts.message),
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: opts.confirm, primary: true, danger: opts.danger }
    ],
    width: 420
  })
  return (await m.result) === 'ok'
}

export async function promptDialog(opts: {
  title: string
  label?: string
  value?: string
  placeholder?: string
  okLabel?: string
}): Promise<string | null> {
  const input = h('input', { class: 'input', type: 'text', value: opts.value ?? '', placeholder: opts.placeholder ?? '' })
  const m = modal({
    title: opts.title,
    body: h('div', { class: 'field' }, opts.label ? h('label', null, opts.label) : null, input),
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: opts.okLabel ?? t('common.ok'), primary: true }
    ],
    width: 420
  })
  input.select()
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      m.close('ok')
    }
  })
  return (await m.result) === 'ok' ? input.value : null
}

export function toast(message: string, kind: 'info' | 'error' | 'success' = 'info', ms = 3200): void {
  const root = document.getElementById('toast-root')!
  const el = h(
    'div',
    { class: `toast ${kind}` },
    h('span', { class: 'toast-icon', html: icon(kind === 'error' ? 'alert' : kind === 'success' ? 'check' : 'info', 16) }),
    h('span', null, message)
  )
  root.appendChild(el)
  requestAnimationFrame(() => el.classList.add('in'))
  setTimeout(() => {
    el.classList.remove('in')
    setTimeout(() => el.remove(), 200)
  }, ms)
}

export interface MenuItem {
  label?: string
  icon?: Parameters<typeof icon>[0]
  action?: () => void
  disabled?: boolean
  separator?: boolean
  danger?: boolean
}

export function contextMenu(x: number, y: number, items: MenuItem[]): void {
  document.querySelectorAll('.ctx-menu').forEach((n) => n.remove())
  const menu = h(
    'div',
    { class: 'ctx-menu', role: 'menu' },
    items.map((it) =>
      it.separator
        ? h('div', { class: 'ctx-sep' })
        : h(
            'button',
            {
              class: `ctx-item ${it.danger ? 'danger' : ''}`,
              disabled: !!it.disabled,
              onclick: () => {
                cleanup()
                it.action?.()
              }
            },
            it.icon ? h('span', { class: 'ctx-icon', html: icon(it.icon, 16) }) : h('span', { class: 'ctx-icon' }),
            h('span', null, it.label ?? '')
          )
    )
  )
  document.body.appendChild(menu)
  const r = menu.getBoundingClientRect()
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`
  function cleanup(): void {
    menu.remove()
    document.removeEventListener('mousedown', onDown, true)
    document.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', cleanup)
  }
  function onDown(e: MouseEvent): void {
    if (!menu.contains(e.target as Node)) cleanup()
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') cleanup()
  }
  setTimeout(() => {
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', cleanup)
  })
}
