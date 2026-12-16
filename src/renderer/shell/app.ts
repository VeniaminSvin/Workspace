import { EXT_KIND, SUPPORTED_EXTS, type DocKind, type SessionData } from '../../shared/types'
import type { Editor, EditorHost } from '../core/editor'
import { baseName, debounce, extOf, h, uid } from '../core/dom'
import { icon } from '../core/icons'
import { bind, getLang, onLangChange, t } from '../core/i18n'
import { confirmDialog, contextMenu, modal, toast } from '../core/modal'
import { getSettings, patchSettings, setRecentLocal, effectiveTheme } from '../core/state'
import { tip } from '../core/tip'
import { createEditor } from '../modules/registry'
import { Doc } from './doc'
import { openSettings } from './settings-dialog'
import { StartPage } from './startpage'
import { TabBar } from './tabbar'

type Pane = 0 | 1
type NewKind = 'word' | 'excel' | 'text' | 'vector'
const UNTITLED_KEY: Record<NewKind, string> = {
  word: 'tab.untitledWord',
  excel: 'tab.untitledExcel',
  text: 'tab.untitledText',
  vector: 'tab.untitledVector'
}

export class App {
  private docs: Doc[] = []
  private active: [Doc | null, Doc | null] = [null, null]
  private focused: Pane = 0
  private split = false
  private splitRatio = 0.5
  private counters: Record<NewKind, number> = { word: 0, excel: 0, text: 0, vector: 0 }
  private tabbar: TabBar
  private panes: [HTMLElement, HTMLElement]
  private workspace: HTMLElement
  private hintsBtn!: HTMLElement
  private langBtn!: HTMLElement
  private themeBtn!: HTMLElement
  private closing = false

  constructor(private root: HTMLElement) {
    this.tabbar = new TabBar({
      docs: () => this.docs,
      isShown: (d) => this.active[d.pane] === d,
      isFocused: (d) => this.active[this.focused] === d,
      activate: (d) => this.activate(d),
      close: (d) => void this.closeDoc(d),
      newTab: () => void this.newStartTab(),
      moveTab: (id, target, after) => this.moveTab(id, target, after),
      menu: (d, x, y) => this.tabMenu(d, x, y)
    })
    this.panes = [h('div', { class: 'pane', dataset: { pane: '0' } }), h('div', { class: 'pane', dataset: { pane: '1' } })]
    const divider = h('div', { class: 'pane-divider' })
    this.workspace = h('main', { id: 'workspace' }, this.panes[0], divider, this.panes[1])
    this.setupDivider(divider)
    for (const p of [0, 1] as Pane[]) {
      this.panes[p].addEventListener('mousedown', () => this.focusPane(p), true)
      this.panes[p].addEventListener('focusin', () => this.focusPane(p))
    }
    root.append(this.buildTitlebar(), this.workspace, h('div', { id: 'drop-overlay' }, h('div', { class: 'drop-box' }, h('div', { html: icon('download', 40) }), bind(h('h2'), 'drop.title'), bind(h('p'), 'drop.sub'))))
    this.applySplitClass()
    this.setupGlobal()
    onLangChange(() => {
      this.tabbar.render()
      this.updateTopButtons()
      this.updateWindowTitle()
      for (const d of this.docs) d.editor?.onLangChange?.()
    })
  }

  // ───────────── titlebar ─────────────
  private buildTitlebar(): HTMLElement {
    this.hintsBtn = tip(
      h(
        'button',
        { class: 'top-btn hints-btn', onclick: () => patchSettings({ hints: !getSettings().hints }) },
        h('span', { html: icon('help', 16) }),
        bind(h('span', { class: 'top-label' }), 'top.hints'),
        h('span', { class: 'mini-switch' }, h('i'))
      ),
      'top.hints',
      'top.hintsDesc',
      'F1'
    )
    this.langBtn = tip(
      h('button', { class: 'top-btn', onclick: () => patchSettings({ lang: getLang() === 'ru' ? 'en' : 'ru' }) }),
      'top.lang',
      'top.langDesc'
    )
    this.themeBtn = tip(
      h('button', { class: 'top-btn icon', onclick: () => patchSettings({ theme: effectiveTheme() === 'dark' ? 'light' : 'dark' }) }),
      'top.theme',
      'top.themeDesc'
    )
    const settingsBtn = tip(
      h('button', { class: 'top-btn icon', html: icon('settings', 17), onclick: () => void openSettings() }),
      'top.settings',
      'top.settingsDesc'
    )
    this.updateTopButtons()
    return h(
      'header',
      { id: 'titlebar' },
      this.tabbar.el,
      h('div', { id: 'titlebar-actions' }, this.hintsBtn, this.langBtn, this.themeBtn, settingsBtn)
    )
  }

  private updateTopButtons(): void {
    const s = getSettings()
    this.hintsBtn.classList.toggle('on', s.hints)
    this.langBtn.innerHTML = ''
    this.langBtn.append(h('span', { html: icon('globe', 16) }), h('span', { class: 'top-label' }, getLang().toUpperCase()))
    this.themeBtn.innerHTML = icon(effectiveTheme() === 'dark' ? 'moon' : 'sun', 17)
  }

  onSettingsChanged(keys: string[]): void {
    this.updateTopButtons()
    if (keys.includes('theme')) for (const d of this.docs) d.editor?.onThemeChange?.()
    if (keys.includes('recent')) for (const d of this.docs) if (d.kind === 'start') (d.editor as StartPage).renderRecent()
  }

  // ───────────── lifecycle ─────────────
  async start(): Promise<void> {
    await this.restoreSession()
    const initial = await window.api.initialFiles()
    if (initial.length) await this.openPaths(initial)
    if (!this.docs.length) await this.newStartTab()
    window.api.onOpenFiles((files) => void this.openPaths(files))
    window.api.onBeforeClose(() => void this.beforeClose())
  }

  private async beforeClose(): Promise<void> {
    if (this.closing) return
    this.closing = true
    try {
      await Promise.all(this.docs.filter((d) => d.dirty).map((d) => this.snapshot(d)))
      await this.persistNow()
    } finally {
      window.api.confirmClose()
    }
  }

  private async restoreSession(): Promise<void> {
    const session = await window.api.getSession()
    if (!session?.docs?.length) return
    let restoredDirty = false
    const byId = new Map<string, Doc>()
    this.split = !!session.split
    this.applySplitClass()
    for (const sd of session.docs) {
      try {
        if (sd.kind === 'start') continue
        let data: Uint8Array | null = null
        let fromRecovery = false
        if (sd.hasRecovery) {
          data = await window.api.readRecovery(sd.id)
          fromRecovery = !!data
        }
        if (!data) {
          if (!sd.path || !(await window.api.exists(sd.path))) continue
          data = await window.api.readFile(sd.path)
        }
        const doc = await this.createDoc(sd.kind, {
          id: sd.id,
          path: sd.path,
          title: sd.title,
          data,
          fromRecovery,
          pane: sd.pane,
          silentActivate: true
        })
        if (doc) {
          byId.set(doc.id, doc)
          if (fromRecovery) restoredDirty = true
        }
      } catch (e) {
        console.error('restore failed', sd, e)
      }
    }
    for (const p of [0, 1] as Pane[]) {
      const id = session.active?.[p]
      const d = (id && byId.get(id)) || this.docs.find((x) => x.pane === p) || null
      this.active[p] = d
    }
    if (!this.docs.some((d) => d.pane === 1)) {
      this.split = false
      this.applySplitClass()
    }
    this.refreshVisibility()
    this.tabbar.render()
    this.updateWindowTitle()
    if (restoredDirty) toast(t('toast.restored'), 'info')
  }

  private buildSession(): SessionData {
    const docs = this.docs
      .filter((d) => d.kind !== 'start' && (d.path || d.dirty))
      .map((d) => ({
        id: d.id,
        kind: d.kind,
        path: d.path,
        title: d.displayTitle,
        dirty: d.dirty,
        pane: d.pane,
        hasRecovery: d.hasRecovery
      }))
    return {
      docs,
      active: [this.active[0]?.id ?? null, this.active[1]?.id ?? null],
      split: this.split
    }
  }

  private persistSoon = debounce(() => void this.persistNow(), 500)

  private async persistNow(): Promise<void> {
    try {
      await window.api.saveSession(this.buildSession())
    } catch (e) {
      console.error('session save failed', e)
    }
  }

  private async snapshot(doc: Doc): Promise<void> {
    if (!doc.dirty || doc.kind === 'start') return
    try {
      const data = await doc.editor.serialize()
      await window.api.writeRecovery(doc.id, data)
      doc.hasRecovery = true
    } catch (e) {
      console.error('snapshot failed', e)
    }
  }

  // ───────────── documents ─────────────
  private activeDoc(): Doc | null {
    return this.active[this.focused]
  }

  private async newStartTab(): Promise<void> {
    await this.createDoc('start', { pane: this.focused })
  }

  private makeHost(doc: Doc): EditorHost {
    return {
      markDirty: () => this.markDirty(doc),
      toast: (m, k) => toast(m, k),
      requestSave: () => void this.save(doc),
      setTitleHint: (title) => {
        doc.title = title
        this.tabbar.render()
      }
    }
  }

  private async createDoc(
    kind: DocKind,
    o: {
      id?: string
      path?: string | null
      title?: string
      titleKey?: string
      titleN?: number
      data?: Uint8Array | null
      fromRecovery?: boolean
      pane?: Pane
      silentActivate?: boolean
    } = {}
  ): Promise<Doc | null> {
    const pane = o.pane ?? this.focused
    const current = this.active[pane]
    const replace = kind !== 'start' && current?.kind === 'start' && !o.silentActivate ? current : null
    const doc = new Doc(o.id ?? uid('doc'), kind, o.path ?? null, o.title)
    if (kind === 'start') {
      doc.titleKey = 'tab.start'
    } else if (o.titleKey) {
      doc.titleKey = o.titleKey
      doc.titleN = o.titleN
    }
    doc.pane = replace ? replace.pane : pane
    if (pane === 1 && !this.split) {
      this.split = true
      this.applySplitClass()
    }
    let editor: Editor
    try {
      editor =
        kind === 'start'
          ? new StartPage({
              createNew: (k) => void this.createNew(k as NewKind),
              openDialog: (only) => void this.openDialog(only),
              openPath: (p) => void this.openPath(p),
              removeRecent: async (p) => {
                setRecentLocal(await window.api.removeRecent(p))
              }
            })
          : await createEditor(kind)
      doc.editor = editor
      await editor.init(this.makeHost(doc))
    } catch (e) {
      toast(t('toast.openError', { name: doc.displayTitle || kind, err: String(e) }), 'error')
      return null
    }
    doc.root.hidden = true
    doc.root.append(editor.root)
    this.panes[doc.pane].append(doc.root)
    if (replace) {
      const i = this.docs.indexOf(replace)
      this.docs.splice(i, 1, doc)
      this.disposeDoc(replace, false)
    } else {
      this.docs.push(doc)
    }
    if (!o.silentActivate) this.activate(doc)
    if (kind !== 'start') {
      try {
        await editor.load(o.data ?? null, { path: doc.path, fromRecovery: !!o.fromRecovery })
        if (o.fromRecovery) {
          doc.dirty = true
          doc.hasRecovery = true
        }
      } catch (e) {
        console.error(e)
        toast(t('toast.openError', { name: doc.displayTitle, err: e instanceof Error ? e.message : String(e) }), 'error')
        void this.closeDoc(doc, true)
        return null
      }
    }
    this.tabbar.render()
    this.persistSoon()
    return doc
  }

  async createNew(kind: NewKind): Promise<void> {
    const used = new Set(this.docs.map((d) => d.displayTitle))
    let n = 1
    while (used.has(t(UNTITLED_KEY[kind], { n }))) n++
    this.counters[kind] = n
    await this.createDoc(kind, { data: null, titleKey: UNTITLED_KEY[kind], titleN: n })
  }

  private samePath(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase()
  }

  async openPaths(paths: string[]): Promise<void> {
    for (const p of paths) await this.openPath(p)
  }

  async openPath(path: string): Promise<void> {
    const ext = extOf(path)
    const kind = EXT_KIND[ext]
    if (!kind || !SUPPORTED_EXTS.includes(ext)) {
      toast(t('toast.unsupported', { name: baseName(path) }), 'error')
      return
    }
    const existing = this.docs.find((d) => d.path && this.samePath(d.path, path))
    if (existing) {
      this.activate(existing)
      return
    }
    let data: Uint8Array
    try {
      data = await window.api.readFile(path)
    } catch (e) {
      toast(t('toast.openError', { name: baseName(path), err: e instanceof Error ? e.message : String(e) }), 'error')
      setRecentLocal(await window.api.removeRecent(path))
      this.onSettingsChanged(['recent'])
      return
    }
    const doc = await this.createDoc(kind, { path, data })
    if (doc) {
      setRecentLocal(await window.api.addRecent(path))
      this.onSettingsChanged(['recent'])
    }
  }

  async openDialog(only?: 'pdf'): Promise<void> {
    const all = [
      { name: t('dlg.filterAll'), extensions: SUPPORTED_EXTS },
      { name: 'Word', extensions: ['docx'] },
      { name: 'Excel / CSV', extensions: ['xlsx', 'xls', 'csv'] },
      { name: 'PDF', extensions: ['pdf'] },
      { name: t('dlg.filterText'), extensions: ['txt', 'md'] },
      { name: 'SVG', extensions: ['svg'] }
    ]
    const filters = only === 'pdf' ? [all[3]] : all
    const files = await window.api.openDialog({ filters, multi: true })
    if (files.length) await this.openPaths(files)
  }

  private markDirty(doc: Doc): void {
    if (doc.dirty) {
      this.scheduleRecovery(doc)
      return
    }
    doc.dirty = true
    this.tabbar.render()
    this.scheduleRecovery(doc)
    this.persistSoon()
  }

  private scheduleRecovery(doc: Doc): void {
    if (doc.recoveryTimer) return
    doc.recoveryTimer = setTimeout(async () => {
      doc.recoveryTimer = undefined
      await this.snapshot(doc)
      this.persistSoon()
    }, 5000)
  }

  async save(doc: Doc | null = this.activeDoc(), saveAs = false): Promise<boolean> {
    if (!doc || doc.kind === 'start' || doc.busy) return false
    const editor = doc.editor
    let path = doc.path
    const convertedPath = doc.kind === 'excel' && path && extOf(path) === 'xls' ? path.replace(/\.xls$/i, '.xlsx') : null
    if (!path || saveAs || convertedPath) {
      const base = convertedPath ?? (path ? baseName(path) : `${doc.displayTitle}.${editor.defaultExt}`)
      const chosen = await window.api.saveDialog({ defaultPath: base, filters: editor.saveFilters() })
      if (!chosen) return false
      path = chosen
      if (!extOf(path)) path += `.${editor.defaultExt}`
    }
    doc.busy = true
    try {
      const data = await editor.serialize(path)
      await window.api.writeFile(path, data)
      doc.path = path
      doc.titleKey = undefined
      doc.dirty = false
      if (doc.recoveryTimer) clearTimeout(doc.recoveryTimer)
      doc.recoveryTimer = undefined
      if (doc.hasRecovery) void window.api.deleteRecovery(doc.id)
      doc.hasRecovery = false
      setRecentLocal(await window.api.addRecent(path))
      this.onSettingsChanged(['recent'])
      toast(t('toast.saved', { name: baseName(path) }), 'success', 1800)
      this.tabbar.render()
      this.updateWindowTitle()
      this.persistSoon()
      return true
    } catch (e) {
      toast(t('toast.saveError', { name: baseName(path), err: e instanceof Error ? e.message : String(e) }), 'error')
      return false
    } finally {
      doc.busy = false
    }
  }

  private async askSave(doc: Doc): Promise<'save' | 'discard' | 'cancel'> {
    this.activate(doc)
    const m = modal({
      title: t('dlg.saveChanges.title'),
      body: h('p', { class: 'modal-text' }, t('dlg.saveChanges.msg', { name: doc.displayTitle })),
      width: 440,
      buttons: [
        { key: 'cancel', label: t('common.cancel') },
        { key: 'discard', label: t('common.dontSave') },
        { key: 'save', label: t('common.save'), primary: true }
      ]
    })
    return (await m.result) as 'save' | 'discard' | 'cancel'
  }

  async closeDoc(doc: Doc, force = false): Promise<void> {
    if (!this.docs.includes(doc)) return
    if (!force && doc.dirty) {
      const r = await this.askSave(doc)
      if (r === 'cancel') return
      if (r === 'save' && !(await this.save(doc))) return
    }
    const siblings = this.docs.filter((d) => d.pane === doc.pane)
    const idx = siblings.indexOf(doc)
    const neighbor = siblings[idx + 1] ?? siblings[idx - 1] ?? null
    const wasActive = this.active[doc.pane] === doc
    this.docs.splice(this.docs.indexOf(doc), 1)
    this.disposeDoc(doc, true)
    if (wasActive) this.active[doc.pane] = neighbor
    this.afterStructureChange()
  }

  private disposeDoc(doc: Doc, deleteRecovery: boolean): void {
    if (doc.recoveryTimer) clearTimeout(doc.recoveryTimer)
    try {
      doc.editor?.destroy()
    } catch (e) {
      console.error(e)
    }
    doc.root.remove()
    if (deleteRecovery && doc.hasRecovery) void window.api.deleteRecovery(doc.id)
  }

  private afterStructureChange(): void {
    if (this.split && !this.docs.some((d) => d.pane === 1)) {
      this.split = false
      this.focused = 0
      this.active[1] = null
    }
    if (!this.docs.some((d) => d.pane === 0) && this.docs.length) {
      for (const d of this.docs) {
        d.pane = 0
        this.panes[0].append(d.root)
      }
      this.active[0] = this.active[1]
      this.active[1] = null
      this.split = false
      this.focused = 0
    }
    this.applySplitClass()
    if (!this.docs.length) {
      void this.newStartTab()
      return
    }
    for (const p of [0, 1] as Pane[]) {
      if (this.active[p] && !this.docs.includes(this.active[p]!)) this.active[p] = null
      if (!this.active[p]) this.active[p] = this.docs.find((d) => d.pane === p) ?? null
    }
    this.refreshVisibility()
    this.tabbar.render()
    this.updateWindowTitle()
    this.persistSoon()
    this.active[this.focused]?.editor?.focus?.()
  }

  activate(doc: Doc): void {
    if (!this.docs.includes(doc)) return
    this.active[doc.pane] = doc
    this.focused = doc.pane
    this.refreshVisibility()
    this.tabbar.render()
    this.updateWindowTitle()
    this.persistSoon()
    requestAnimationFrame(() => doc.editor?.focus?.())
  }

  private focusPane(p: Pane): void {
    if (this.focused === p || !this.active[p]) return
    this.focused = p
    this.tabbar.render()
    this.updateWindowTitle()
  }

  private refreshVisibility(): void {
    for (const d of this.docs) {
      const shown = this.active[d.pane] === d
      const was = !d.root.hidden
      d.root.hidden = !shown
      if (shown && !was) d.editor?.onShow?.()
      if (!shown && was) d.editor?.onHide?.()
    }
    this.workspace.dataset.focused = String(this.focused)
  }

  private updateWindowTitle(): void {
    const d = this.activeDoc()
    document.title = d ? `${d.displayTitle}${d.dirty ? ' •' : ''} — Workspace` : 'Workspace'
  }

  private moveTab(id: string, targetId: string, after: boolean): void {
    if (id === targetId) return
    const from = this.docs.findIndex((d) => d.id === id)
    if (from < 0) return
    const [doc] = this.docs.splice(from, 1)
    let to = this.docs.findIndex((d) => d.id === targetId)
    if (to < 0) {
      this.docs.push(doc)
    } else {
      if (after) to++
      this.docs.splice(to, 0, doc)
    }
    this.tabbar.render()
    this.persistSoon()
  }

  // ───────────── split view ─────────────
  private applySplitClass(): void {
    this.workspace.classList.toggle('split', this.split)
    this.workspace.style.setProperty('--split', `${this.splitRatio * 100}%`)
  }

  private async toggleSplit(doc: Doc): Promise<void> {
    if (doc.pane === 0) {
      const left = this.docs.filter((d) => d.pane === 0)
      if (left.length <= 1) await this.createDoc('start', { pane: 0, silentActivate: true })
      const wasActive = this.active[0] === doc
      doc.pane = 1
      this.split = true
      this.panes[1].append(doc.root)
      this.active[1] = doc
      if (wasActive) this.active[0] = this.docs.find((d) => d.pane === 0) ?? null
    } else {
      const wasActive = this.active[1] === doc
      doc.pane = 0
      this.panes[0].append(doc.root)
      this.active[0] = doc
      if (wasActive) this.active[1] = this.docs.find((d) => d.pane === 1) ?? null
    }
    this.focused = doc.pane
    this.afterStructureChange()
    this.activate(doc)
  }

  private setupDivider(divider: HTMLElement): void {
    divider.addEventListener('mousedown', (e) => {
      e.preventDefault()
      const rect = this.workspace.getBoundingClientRect()
      const onMove = (ev: MouseEvent): void => {
        this.splitRatio = Math.min(0.8, Math.max(0.2, (ev.clientX - rect.left) / rect.width))
        this.applySplitClass()
      }
      const onUp = (): void => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        document.body.classList.remove('resizing')
      }
      document.body.classList.add('resizing')
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    })
  }

  // ───────────── menus ─────────────
  private tabMenu(doc: Doc, x: number, y: number): void {
    contextMenu(x, y, [
      doc.kind !== 'start'
        ? { label: t('common.save'), icon: 'save', action: () => void this.save(doc), disabled: !doc.dirty && !!doc.path }
        : { separator: true },
      {
        label: doc.pane === 0 ? t('tab.splitRight') : t('tab.splitBack'),
        icon: 'columns',
        action: () => void this.toggleSplit(doc),
        disabled: doc.kind === 'start' && doc.pane === 0 && this.docs.length < 2
      },
      { separator: true },
      {
        label: t('tab.reveal'),
        icon: 'folder',
        disabled: !doc.path,
        action: () => doc.path && void window.api.reveal(doc.path)
      },
      {
        label: t('tab.copyPath'),
        icon: 'copy',
        disabled: !doc.path,
        action: () => {
          if (doc.path) {
            void navigator.clipboard.writeText(doc.path)
            toast(t('toast.pathCopied'), 'info', 1500)
          }
        }
      },
      { separator: true },
      { label: t('tab.close'), icon: 'x', action: () => void this.closeDoc(doc) },
      {
        label: t('tab.closeOthers'),
        action: async () => {
          for (const d of [...this.docs]) if (d !== doc) await this.closeDoc(d)
        },
        disabled: this.docs.length < 2
      }
    ])
  }

  // ───────────── global events ─────────────
  private setupGlobal(): void {
    window.addEventListener('keydown', (e) => this.onKey(e))

    const overlay = document.getElementById('drop-overlay')!
    let depth = 0
    const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files')
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return
      depth++
      overlay.classList.add('on')
    })
    window.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (!depth) overlay.classList.remove('on')
    })
    window.addEventListener('dragover', (e) => {
      if (hasFiles(e)) e.preventDefault()
    })
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth = 0
      overlay.classList.remove('on')
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => window.api.getPathForFile(f)).filter(Boolean)
      if (paths.length) void this.openPaths(paths)
    })
  }

  private onKey(e: KeyboardEvent): void {
    if (document.querySelector('.modal-backdrop')) return
    const doc = this.activeDoc()
    if (doc?.editor?.handleKey?.(e)) {
      e.preventDefault()
      return
    }
    const mod = e.ctrlKey || e.metaKey
    if (e.code === 'F1') {
      e.preventDefault()
      void patchSettings({ hints: !getSettings().hints })
      return
    }
    if (!mod) return
    const code = e.code
    const handled = (fn: () => void): void => {
      e.preventDefault()
      fn()
    }
    if (code === 'KeyT' && !e.shiftKey) return handled(() => void this.newStartTab())
    if (code === 'KeyW' && !e.shiftKey) return handled(() => doc && void this.closeDoc(doc))
    if (code === 'KeyO') return handled(() => void this.openDialog())
    if (code === 'KeyN' && !e.shiftKey) return handled(() => void this.createNew('word'))
    if (code === 'KeyS') return handled(() => void this.save(doc, e.shiftKey))
    if (code === 'Backslash') return handled(() => doc && void this.toggleSplit(doc))
    if (code === 'Tab' || code === 'PageDown' || code === 'PageUp') {
      const back = code === 'PageUp' || (code === 'Tab' && e.shiftKey)
      return handled(() => this.cycle(back ? -1 : 1))
    }
    if (/^Digit[1-9]$/.test(code)) {
      const n = Number(code.slice(5))
      return handled(() => {
        const target = n === 9 ? this.docs[this.docs.length - 1] : this.docs[n - 1]
        if (target) this.activate(target)
      })
    }
  }

  private cycle(dir: 1 | -1): void {
    if (this.docs.length < 2) return
    const cur = this.activeDoc()
    const i = cur ? this.docs.indexOf(cur) : 0
    this.activate(this.docs[(i + dir + this.docs.length) % this.docs.length])
  }
}
