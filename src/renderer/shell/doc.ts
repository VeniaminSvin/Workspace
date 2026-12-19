import type { DocKind } from '../../shared/types'
import type { Editor } from '../core/editor'
import { baseName } from '../core/dom'
import { t } from '../core/i18n'
import type { FileActions } from './file-actions'

export class Doc {
  path: string | null
  title: string
  titleKey?: string
  titleN?: number
  dirty = false
  hasRecovery = false
  pane: 0 | 1 = 0
  editor!: Editor
  readonly root: HTMLElement
  recoveryTimer?: ReturnType<typeof setTimeout>
  actions?: FileActions
  revision = 0
  pinned = false
  moving = false
  busy = false

  constructor(
    readonly id: string,
    readonly kind: DocKind,
    path: string | null,
    title?: string
  ) {
    this.path = path
    this.title = title ?? (path ? baseName(path) : '')
    this.root = document.createElement('div')
    this.root.className = `doc doc-${kind}`
  }

  get displayTitle(): string {
    if (this.path) return baseName(this.path)
    if (this.titleKey) return t(this.titleKey, { n: this.titleN ?? 1 })
    return this.title
  }
}
