import { h, clear } from '../core/dom'
import { icon } from '../core/icons'
import { tip } from '../core/tip'
import { bind, t } from '../core/i18n'
import type { Doc } from './doc'

export interface TabBarHost {
  docs(): Doc[]
  isShown(doc: Doc): boolean
  isFocused(doc: Doc): boolean
  activate(doc: Doc): void
  close(doc: Doc): void
  newTab(): void
  moveTab(id: string, targetId: string, after: boolean): void
  menu(doc: Doc, x: number, y: number): void
}

const KIND_ICON = { start: 'start', word: 'word', excel: 'excel', pdf: 'pdf', text: 'text', vector: 'vector' } as const

export class TabBar {
  private list = h('div', { id: 'tabs', role: 'tablist' })
  private prev = this.scrollButton('left', 'tab.scrollLeft')
  private next = this.scrollButton('right', 'tab.scrollRight')
  readonly el = h('div', { class: 'tab-strip' }, this.prev, this.list, this.next)
  readonly plus: HTMLElement

  constructor(private host: TabBarHost) {
    this.plus = tip(
      bind(h('button', { class: 'tab-plus', html: icon('plus', 17), onclick: () => host.newTab() }), 'tab.newTab', 'aria-label'),
      'tab.newTab',
      'tab.newTabDesc',
      'Ctrl+T'
    )
    this.list.addEventListener('wheel', (e) => {
      if (e.ctrlKey || this.prev.hidden || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return
      e.preventDefault()
      this.list.scrollLeft += e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : 1)
    }, { passive: false })
    this.list.addEventListener('scroll', () => this.updateArrows())
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.layout()).observe(this.el)
  }

  private scrollButton(dir: 'left' | 'right', label: string): HTMLButtonElement {
    return tip(bind(h('button', {
      class: 'tab-scroll', hidden: true, html: icon(dir, 16),
      onclick: () => {
        this.list.scrollLeft += (dir === 'left' ? -1 : 1) * Math.max(84, this.list.clientWidth - 84)
      }
    }), label, 'aria-label'), label)
  }

  private updateArrows(): void {
    this.prev.disabled = this.list.scrollLeft <= 0
    this.next.disabled = this.list.scrollLeft + this.list.clientWidth >= this.list.scrollWidth - 1
  }

  private layout(): void {
    // Measure against the entire strip so the arrows disappear as soon as the tabs fit.
    const fits = this.list.scrollWidth <= this.el.clientWidth
    this.prev.hidden = this.next.hidden = fits
    if (!fits) {
      this.list.querySelector<HTMLElement>('.focused')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      this.updateArrows()
    }
  }

  render(): void {
    const prev = this.list.scrollLeft
    clear(this.list)
    for (const doc of this.host.docs()) this.list.append(this.tab(doc))
    this.list.scrollLeft = prev
    this.layout()
  }

  private tab(doc: Doc): HTMLElement {
    const shown = this.host.isShown(doc)
    const focused = this.host.isFocused(doc)
    const closeBtn = tip(
      h('button', {
        class: 'tab-close',
        html: icon('x', 14),
        onmousedown: (e: Event) => e.stopPropagation(),
        onclick: (e: Event) => {
          e.stopPropagation()
          this.host.close(doc)
        },
        'aria-label': t('tab.close')
      }),
      'tab.close',
      undefined,
      'Ctrl+W'
    )
    const el = h(
      'div',
      {
        class: `tab k-${doc.kind} ${shown ? 'shown' : ''} ${focused ? 'focused' : ''} ${doc.pane === 1 ? 'right' : ''}`,
        role: 'tab',
        'aria-selected': String(shown),
        draggable: true,
        title: doc.path ?? doc.displayTitle,
        dataset: { id: doc.id },
        // Keep the drag source mounted until the pointer gesture is resolved.
        onclick: () => this.host.activate(doc),
        onmousedown: (e: MouseEvent) => {
          if (e.button === 1) {
            e.preventDefault()
            this.host.close(doc)
          }
        },
        oncontextmenu: (e: MouseEvent) => {
          e.preventDefault()
          this.host.menu(doc, e.clientX, e.clientY)
        }
      },
      h('span', { class: 'tab-icon', html: icon(KIND_ICON[doc.kind], 16) }),
      h('span', { class: 'tab-title' }, doc.displayTitle),
      doc.dirty ? h('span', { class: 'tab-dirty', title: t('tab.unsaved') }) : null,
      closeBtn
    )
    el.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('application/x-ws-tab', doc.id)
      e.dataTransfer!.effectAllowed = 'move'
      el.classList.add('dragging')
    })
    el.addEventListener('dragend', () => {
      el.classList.remove('dragging')
      this.el.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'))
    })
    el.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('application/x-ws-tab')) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const after = e.clientX > r.left + r.width / 2
      el.classList.toggle('drop-before', !after)
      el.classList.toggle('drop-after', after)
    })
    el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after'))
    el.addEventListener('drop', (e) => {
      const id = e.dataTransfer?.getData('application/x-ws-tab')
      if (!id) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      this.host.moveTab(id, doc.id, e.clientX > r.left + r.width / 2)
    })
    return el
  }
}
