import type { DocKind, FileFilter } from '../../shared/types'
import type { Editor } from '../core/editor'
import { h } from '../core/dom'
import { icon } from '../core/icons'
import { bind } from '../core/i18n'

export class PlaceholderEditor implements Editor {
  readonly root = h('div', { class: 'placeholder' })
  readonly defaultExt: string

  constructor(readonly kind: DocKind) {
    this.defaultExt = kind === 'word' ? 'docx' : kind === 'excel' ? 'xlsx' : 'txt'
  }

  saveFilters(): FileFilter[] {
    return [{ name: this.defaultExt.toUpperCase(), extensions: [this.defaultExt] }]
  }

  init(): void {
    this.root.append(
      h('div', { class: 'placeholder-icon', html: icon(this.kind === 'excel' ? 'excel' : 'word', 40) }),
      bind(h('h2'), 'ph.title'),
      bind(h('p'), 'ph.desc')
    )
  }

  async load(): Promise<void> {}

  async serialize(): Promise<Uint8Array | string> {
    return new Uint8Array()
  }

  destroy(): void {}
}
