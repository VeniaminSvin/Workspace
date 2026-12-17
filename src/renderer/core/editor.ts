import type { DocKind, FileFilter } from '../../shared/types'

export interface EditorHost {
  markDirty(): void
  toast(message: string, kind?: 'info' | 'error' | 'success'): void
  attachToolbar(bar: HTMLElement, ribbon?: boolean): void
  setTitleHint(title: string): void
}

export interface LoadContext {
  path: string | null
  fromRecovery: boolean
}

export interface Editor {
  readonly kind: DocKind
  readonly root: HTMLElement
  readonly defaultExt: string
  saveFilters(): FileFilter[]
  init(host: EditorHost): void | Promise<void>
  /** data === null — создать пустой документ */
  load(data: Uint8Array | null, ctx: LoadContext): Promise<void>
  prepareSave?(): void
  serialize(path?: string): Promise<Uint8Array | string>
  /** вызывается, когда вкладка стала видимой */
  onShow?(): void
  onHide?(): void
  onThemeChange?(): void
  onLangChange?(): void
  /** true — клавиша обработана редактором */
  handleKey?(e: KeyboardEvent): boolean
  focus?(): void
  destroy(): void
}
