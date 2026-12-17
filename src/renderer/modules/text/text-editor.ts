import type { FileFilter } from '../../../shared/types'
import type { Editor, EditorHost, LoadContext } from '../../core/editor'
import { h } from '../../core/dom'
import { icon } from '../../core/icons'
import { bind, t, onLangChange } from '../../core/i18n'
import { tip } from '../../core/tip'
import '../../locales/text'

export class TextEditor implements Editor {
  readonly kind = 'text' as const
  readonly defaultExt = 'txt'
  readonly root = h('div', { class: 'text-editor' })
  private host!: EditorHost
  private area!: HTMLTextAreaElement
  private status!: HTMLElement
  private size = 15
  private wrap = true
  private off?: () => void

  saveFilters(): FileFilter[] {
    return [
      { name: 'Text', extensions: ['txt'] },
      { name: 'Markdown', extensions: ['md'] }
    ]
  }

  init(host: EditorHost): void {
    this.host = host
    this.area = h('textarea', { class: 'text-area', spellcheck: true })
    bind(this.area, 'text.placeholder', 'placeholder')
    this.status = h('div', { class: 'text-status' })
    const wrapBtn = h('button', { class: 'tb-btn', onclick: () => this.toggleWrap() }, bind(h('span'), 'text.wrap'))
    tip(wrapBtn, 'text.wrap', 'text.wrapDesc')
    const minus = tip(
      h('button', { class: 'tb-btn icon', html: icon('zoomOut'), onclick: () => this.setSize(this.size - 1) }),
      'text.smaller'
    )
    const plus = tip(
      h('button', { class: 'tb-btn icon', html: icon('zoomIn'), onclick: () => this.setSize(this.size + 1) }),
      'text.bigger'
    )
    const toolbar = h('div', { class: 'toolbar' }, wrapBtn, h('div', { class: 'tb-sep' }), minus, plus)
    host.attachToolbar(toolbar)
    this.root.append(toolbar, this.area, this.status)
    this.area.addEventListener('input', () => {
      this.host.markDirty()
      this.updateStatus()
    })
    this.off = onLangChange(() => this.updateStatus())
    this.applyStyle()
  }

  private toggleWrap(): void {
    this.wrap = !this.wrap
    this.applyStyle()
  }

  private setSize(n: number): void {
    this.size = Math.max(9, Math.min(36, n))
    this.applyStyle()
  }

  private applyStyle(): void {
    this.area.style.fontSize = `${this.size}px`
    this.area.style.whiteSpace = this.wrap ? 'pre-wrap' : 'pre'
    this.area.wrap = this.wrap ? 'soft' : 'off'
  }

  private updateStatus(): void {
    const v = this.area.value
    const lines = v.length ? v.split('\n').length : 1
    this.status.textContent = t('text.status', { lines, chars: v.length })
  }

  async load(data: Uint8Array | null, _ctx: LoadContext): Promise<void> {
    this.area.value = data ? new TextDecoder('utf-8').decode(data).replace(/^\uFEFF/, '') : ''
    this.updateStatus()
  }

  async serialize(): Promise<string> {
    return this.area.value
  }

  onShow(): void {
    this.focus()
  }

  focus(): void {
    this.area.focus()
  }

  destroy(): void {
    this.off?.()
  }
}
