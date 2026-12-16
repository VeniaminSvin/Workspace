import type { Editor } from '../core/editor'
import type { DocKind } from '../../shared/types'
import { baseName, dirName, h, clear } from '../core/dom'
import { icon, type IconName } from '../core/icons'
import { bind, onLangChange } from '../core/i18n'
import { getSettings } from '../core/state'
import { tip } from '../core/tip'

export interface StartActions {
  createNew(kind: DocKind): void
  openDialog(only?: 'pdf'): void
  openPath(path: string): void
  removeRecent(path: string): Promise<void>
}

export class StartPage implements Editor {
  readonly kind = 'start' as const
  readonly defaultExt = ''
  readonly root = h('div', { class: 'start' })
  private list!: HTMLElement
  private off?: () => void

  constructor(private actions: StartActions) {}

  saveFilters(): never[] {
    return []
  }

  init(): void {
    const tile = (
      cls: string,
      ic: IconName,
      titleKey: string,
      descKey: string,
      onclick?: () => void,
      soon = false
    ): HTMLElement => {
      const el = h(
        'button',
        { class: `tile ${cls} ${soon ? 'soon' : ''}`, onclick, disabled: soon },
        h('span', { class: 'tile-icon', html: icon(ic, 26) }),
        h('span', { class: 'tile-text' }, bind(h('span', { class: 'tile-title' }), titleKey), bind(h('span', { class: 'tile-desc' }), descKey)),
        soon ? bind(h('span', { class: 'tile-badge' }), 'start.soon') : null
      )
      return el
    }
    this.list = h('div', { class: 'recent-list' })
    this.root.append(
      h(
        'div',
        { class: 'start-inner' },
        h('div', { class: 'start-head' }, bind(h('h1'), 'start.title'), bind(h('p'), 'start.sub')),
        h(
          'div',
          { class: 'tiles' },
          tile('t-word', 'word', 'start.word', 'start.wordDesc', () => this.actions.createNew('word')),
          tile('t-excel', 'excel', 'start.excel', 'start.excelDesc', () => this.actions.createNew('excel')),
          tile('t-pdf', 'pdf', 'start.pdf', 'start.pdfDesc', () => this.actions.openDialog('pdf')),
          tile('t-vector', 'vector', 'start.vector', 'start.vectorDesc', () => this.actions.createNew('vector'))
        ),
        h(
          'div',
          { class: 'start-actions' },
          tip(
            h('button', { class: 'btn', onclick: () => this.actions.openDialog() }, h('span', { html: icon('folder', 16) }), bind(h('span'), 'start.open')),
            'start.open'
          ),
          bind(h('span', { class: 'muted' }), 'start.drop')
        ),
        h('div', { class: 'recent' }, bind(h('h2'), 'start.recent'), this.list)
      )
    )
    this.off = onLangChange(() => this.renderRecent())
    this.renderRecent()
  }

  async load(): Promise<void> {}

  async serialize(): Promise<string> {
    return ''
  }

  onShow(): void {
    this.renderRecent()
  }

  renderRecent(): void {
    clear(this.list)
    const recent = getSettings().recent
    if (!recent.length) {
      this.list.append(bind(h('div', { class: 'empty' }), 'start.noRecent'))
      return
    }
    for (const p of recent.slice(0, 12)) {
      const ext = p.split('.').pop()?.toLowerCase() ?? ''
      const ic: IconName = ext === 'pdf' ? 'pdf' : ext === 'docx' ? 'word' : ext === 'xlsx' || ext === 'csv' ? 'excel' : ext === 'svg' ? 'vector' : 'text'
      const row = h(
        'div',
        { class: 'recent-row', onclick: () => this.actions.openPath(p), title: p },
        h('span', { class: `recent-icon k-${ic}`, html: icon(ic, 18) }),
        h('span', { class: 'recent-name' }, baseName(p)),
        h('span', { class: 'recent-dir' }, dirName(p)),
        tip(
          h('button', {
            class: 'icon-btn small',
            html: icon('x', 14),
            onclick: (e: Event) => {
              e.stopPropagation()
              this.actions.removeRecent(p).then(() => this.renderRecent())
            }
          }),
          'start.removeRecent'
        )
      )
      this.list.append(row)
      window.api.exists(p).then((ok) => {
        if (!ok) {
          row.classList.add('missing')
          row.title = p
        }
      })
    }
  }

  destroy(): void {
    this.off?.()
  }
}
