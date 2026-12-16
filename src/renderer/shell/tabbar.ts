import { h, clear } from '../core/dom'
import { icon } from '../core/icons'
import { tip } from '../core/tip'
import { t } from '../core/i18n'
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
  readonly el = h('div', { id: 'tabs', role: 'tablist' })
  readonly plus: HTMLElement

  constructor(private host: TabBarHost) {
    this.plus = tip(
      h('button', { class: 'tab-plus', html: icon('plus', 16), onclick: () => host.newTab(), 'aria-label': t('tab.newTab') }),
      'tab.newTab',
      'tab.newTabDesc',
      'Ctrl+T'
    )
  }

  render(): void {
    const prev = this.el.scrollLeft
    clear(this.el)
    for (const doc of this.host.docs()) this.el.append(this.tab(doc))
    this.el.append(this.plus)
    this.el.scrollLeft = prev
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
        title: doc.path ?? '',
        dataset: { id: doc.id },
        onmousedown: (e: MouseEvent) => {
          if (e.button === 0) this.host.activate(doc)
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
