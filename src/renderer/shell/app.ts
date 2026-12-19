import { EXT_KIND, SUPPORTED_EXTS, type BrowserState, type DocKind, type SessionData } from '../../shared/types'
import type { Editor, EditorHost } from '../core/editor'
import { baseName, debounce, extOf, h, uid } from '../core/dom'
import { icon } from '../core/icons'
import { getLang, pruneBindings, bind, onLangChange, t } from '../core/i18n'
import { confirmDialog, contextMenu, modal, toast } from '../core/modal'
import { getSettings, patchSettings, setRecentLocal } from '../core/state'
import { tip } from '../core/tip'
import { createEditor } from '../modules/registry'
import { Doc } from './doc'
import { FileActions } from './file-actions'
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
  private closing = false
  private windowCount=1
  private closed: {kind:DocKind; path:string|null; pinned:boolean; title:string; browser?:BrowserState}[]=[]
  private orderTabs():void {
    this.docs.sort((a,b)=>Number(b.pinned)-Number(a.pinned))
    this.tabbar.render()
    this.persistSoon()
  }
  private async reopen():Promise<void>{
    const item=this.closed.pop()
    if(!item){toast(getLang()==='ru'?'Нет закрытых вкладок':'No closed tabs');return}
    if(item.path){
      await this.openPath(item.path)
      const doc=this.docs.find(d=>d.path && this.samePath(d.path,item.path!))
      if(!doc)return
      doc.pinned=item.pinned
    }else{
      const doc=await this.createDoc(item.kind,{title:item.title,pinned:item.pinned})
      if(doc?.editor instanceof StartPage&&item.browser)await doc.editor.restore(item.browser)
    }
    this.orderTabs()
  }
  private async transfer(doc:Doc,target=0,insertX?:number):Promise<void>{
    if(doc.busy||doc.moving||this.closing||!this.docs.includes(doc))return
    if(doc.editor instanceof StartPage&&doc.editor.converting){
      toast(getLang()==='ru'?'Дождитесь окончания конвертации':'Wait for the conversion to finish')
      return
    }
    doc.moving=true
    const last=this.docs.length===1
    try{
      doc.editor.prepareSave?.()
      doc.root.inert=true
      const revision=doc.revision
      const bytes=doc.dirty ? await doc.editor.serialize() : null
      const data=typeof bytes==='string'?new TextEncoder().encode(bytes):bytes
      const browser=doc.editor instanceof StartPage?doc.editor.snapshot():undefined
      const ok=await window.api.transfer({kind:doc.kind,browser,insertX,path:doc.path,title:doc.displayTitle,pinned:doc.pinned,dirty:doc.dirty,data},target)
      if(!ok||revision!==doc.revision)throw Error()
      doc.moving=false
      await this.closeDoc(doc,true)
      await this.persistNow()
      if(last && target && !this.docs.some(d=>d.kind!=='start'))window.api.closeEmpty()
    }catch{
      toast(getLang()==='ru'?'Не удалось перенести вкладку. Проверьте, не открыт ли файл в другом окне.':'Transfer failed. Check if the file is already open.', 'error')
    }finally{doc.moving=false;doc.root.inert=false}
  }

  constructor(private root: HTMLElement) {
    this.tabbar = new TabBar({
      docs: () => this.docs,
      detach:async(d,x,y)=>{
        const target=await window.api.tabDestination(x,y)
        if(this.docs.includes(d))await this.transfer(d,target.id,target.left)
      },
      reopen:()=>void this.reopen(),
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
      this.updateWindowTitle()
      for (const d of this.docs) {
        d.actions?.refresh(d.pane === 1)
        d.editor?.onLangChange?.()
      }
    })
  }

  // ───────────── titlebar ─────────────
  private buildTitlebar(): HTMLElement {
    const settings = bind(
      h('button', { class: 'top-btn', html: icon('settings', 18), onclick: () => void openSettings() }),
      'top.settings', 'aria-label'
    )
    return h(
      'header',
      { id: 'titlebar' },
      this.tabbar.el,
      this.tabbar.plus,
      h('div', { id: 'window-grip', 'aria-hidden': 'true' }),
      tip(settings, 'top.settings', 'top.settingsDesc')
    )
  }

  onSettingsChanged(keys: string[]): void {
    if (keys.includes('theme')) for (const d of this.docs) d.editor?.onThemeChange?.()
    if (keys.includes('recent')||keys.includes('starred')) for (const d of this.docs) if (d.kind === 'start') (d.editor as StartPage).renderRecent()
  }

  // ───────────── lifecycle ─────────────
  async start(): Promise<void> {
    window.api.windowCount(count=>{this.windowCount=count})
    window.api.syncSettings(p=>void patchSettings(p,false))
    window.api.receive(async ({data,token})=>{
      let ok=false
      try{
        const {path,kind,dirty,pinned,title}=data
        if(path&&this.docs.some(d=>d.path&&this.samePath(d.path,path)))return
        const bytes=data.data??(path?await window.api.readFile(path):null)
        const before=data.insertX===undefined?null:this.tabbar.before(data.insertX)
        const doc=await this.createDoc(kind,{path,title,pinned,data:bytes,fromRecovery:dirty,keepHome:this.docs.length>1,transferred:true})
        if(doc&&before)this.moveTab(doc.id,before,false)
        if(!doc)return
        if(doc.editor instanceof StartPage&&data.browser)await doc.editor.restore(data.browser)
        if(dirty){
          doc.hasRecovery=false
          await this.snapshot(doc)
          if(!doc.hasRecovery){await this.closeDoc(doc,true);return}
        }
        await this.persistNow()
        ok=true
      }finally{window.api.received(token,ok)}
    })
    await this.restoreSession()
    const initial = await window.api.initialFiles()
    if (initial.length) await this.openPaths(initial)
    if (!this.docs.length) await this.newStartTab()
    window.api.ready()
    window.api.onOpenFiles((files) => void this.openPaths(files))
    window.api.onBeforeClose(() => void this.beforeClose())
  }

  private async beforeClose(): Promise<void> {
    if (this.closing) return
    this.closing = true
    try {
      for(const doc of this.docs)if(!doc.busy)doc.editor.prepareSave?.()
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
      // The former image editor stored lossless PNG recovery data. Never overwrite the original.
      if(String(sd.kind)==='image'){
        if(sd.hasRecovery){
          const bytes=await window.api.readRecovery(sd.id)
          if(bytes){
            const name=baseName(sd.title).replace(/\.[^.]+$/,'')+'-recovered.png'
            const path=await window.api.saveDialog({defaultPath:name,filters:[{name:'PNG',extensions:['png']}]})
            if(path)await window.api.createCopy(path,bytes).catch(()=>toast(t('toast.saveError',{name,err:path}),'error'))
          }
        }
        continue
      }
      try {
        if(sd.kind==='start' && !sd.pinned) continue
        let data: Uint8Array | null = null
        let fromRecovery = false
        if (sd.hasRecovery) {
          data = await window.api.readRecovery(sd.id)
          fromRecovery = !!data
        }
        if (!data && sd.kind!=='start') {
          if(sd.path){
            if (!(await window.api.exists(sd.path)))continue
            data=await window.api.readFile(sd.path)
          }else if(!sd.pinned||sd.dirty)continue
        }
        const doc = await this.createDoc(sd.kind, {
          id: sd.id, pinned:sd.pinned,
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
      .filter((d) => d.kind==='start'?d.pinned:(d.path || d.dirty || d.pinned))
      .map((d) => ({
        id: d.id, pinned:d.pinned,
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
      attachToolbar: (bar, ribbon = false) => {
        doc.actions = new FileActions(bar, ribbon, {
          save: (as) => void this.save(doc, as),
          open: () => void this.openDialog(),
          newTab: () => void this.newStartTab(),
          split: () => void this.toggleSplit(doc),
          close: () => void this.closeDoc(doc)
        }, doc.kind === 'pdf')
      },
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
      pinned?: boolean
      keepHome?: boolean
      transferred?: boolean
      silentActivate?: boolean
    } = {}
  ): Promise<Doc | null> {
    const pane = o.pane ?? this.focused
    const current = this.active[pane]
    const replace = (kind !== 'start'||o.transferred) && current?.editor instanceof StartPage &&
      current.editor.pristine && !current.pinned && !o.keepHome && !o.silentActivate ? current : null
    const doc = new Doc(o.id ?? uid('doc'), kind, o.path ?? null, o.title)
    if (kind === 'start') {
      doc.titleKey = 'tab.start'
    } else if (o.titleKey) {
      doc.titleKey = o.titleKey
      doc.titleN = o.titleN
    }
    doc.pinned=!!o.pinned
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

              openPath: (p) => this.openPath(p,true),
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
    doc.busy = kind !== 'start'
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
    if(doc.pinned)this.docs.sort((a,b)=>Number(b.pinned)-Number(a.pinned))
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
    doc.busy = false
    doc.actions?.setState('save')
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

  async openPath(path: string,keepHome=false): Promise<void> {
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
    const doc = await this.createDoc(kind, { path, data, keepHome })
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
    doc.revision++
    if (doc.dirty) {
      this.scheduleRecovery(doc)
      return
    }
    doc.dirty = true
    if (!doc.busy) doc.actions?.setState('save')
    this.updateWindowTitle()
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
    if (!doc || doc.kind === 'start' || doc.busy || doc.moving) return false
    const editor = doc.editor
    let path = doc.path
    doc.busy = true
    doc.actions?.setState('saving')
    let saved = false
    try {
      editor.prepareSave?.()
      const convertedPath = doc.kind === 'excel' && path && extOf(path) === 'xls' ? path.replace(/\.xls$/i, '.xlsx') : null
      if (!path || saveAs || convertedPath) {
        const base = convertedPath ?? (path ? baseName(path) : `${doc.displayTitle}.${editor.defaultExt}`)
        const chosen = await window.api.saveDialog({ defaultPath: base, filters: editor.saveFilters() })
        if (!chosen) return false
        path = chosen
        if (!extOf(path)) path += `.${editor.defaultExt}`
      }
      const revision = doc.revision
      const data = await editor.serialize(path)
      await window.api.writeFile(path, data)
      doc.path = path
      doc.titleKey = undefined
      saved = true
      // Edits made while the file was being written still need saving.
      if (doc.revision === revision) {
        doc.dirty = false
        if (doc.recoveryTimer) clearTimeout(doc.recoveryTimer)
        doc.recoveryTimer = undefined
        if (doc.hasRecovery) void window.api.deleteRecovery(doc.id)
        doc.hasRecovery = false
      }
      try {
        setRecentLocal(await window.api.addRecent(path))
        this.onSettingsChanged(['recent'])
      } catch (e) {
        console.error('Could not update recent files', e)
      }
      if (!doc.dirty) toast(t('toast.saved', { name: baseName(path) }), 'success', 1800)
      this.tabbar.render()
      this.updateWindowTitle()
      this.persistSoon()
      return !doc.dirty
    } catch (e) {
      toast(t('toast.saveError', { name: path ? baseName(path) : doc.displayTitle, err: e instanceof Error ? e.message : String(e) }), 'error')
      return false
    } finally {
      doc.busy = false
      doc.actions?.setState(saved && !doc.dirty ? 'saved' : 'save')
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
    if(!force && (doc.busy||doc.moving))return
    if(!force)doc.editor.prepareSave?.()
    if (!force && doc.dirty) {
      const r = await this.askSave(doc)
      if (r === 'cancel') return
      if (r === 'save' && !(await this.save(doc))) return
    }
    if(!force && (doc.path || !doc.dirty)){
      const browser=doc.editor instanceof StartPage?doc.editor.snapshot():undefined
      this.closed.push({kind:doc.kind,path:doc.path,pinned:doc.pinned,title:doc.displayTitle,browser})
      if(this.closed.length>30)this.closed.shift()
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
    pruneBindings()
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
      if (shown) d.actions?.refresh(d.pane === 1)
      if (shown && !was) d.editor?.onShow?.()
      if (!shown && was) {
        d.root.querySelectorAll<HTMLElement>('.file-dropdown').forEach((menu) => menu.hidePopover?.())
        d.editor?.onHide?.()
      }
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
    this.orderTabs()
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
    const ru=getLang()==='ru'
    contextMenu(x, y, [
      {label:doc.pinned?(ru?'Открепить':'Unpin'):(ru?'Закрепить':'Pin'),icon:'pin',action:()=>{doc.pinned=!doc.pinned;this.orderTabs()}},
      {label:ru?'В отдельное окно':'Move to new window',icon:'columns',action:()=>void this.transfer(doc)},
      ...(this.windowCount>1?[{label:ru?'Перенести в другое окно':'Move to other window',icon:'left' as const,action:()=>void this.transfer(doc,-1)}]:[]),
      ...(doc.path?[{label:(getSettings().starred??[]).some(s=>this.samePath(s,doc.path!))?(ru?'Убрать из избранного':'Remove from Starred'):(ru?'В избранное':'Add to Starred'),icon:'star' as const,action:async()=>{await patchSettings({starred:await window.api.toggleStar(doc.path!)},false)}}]:[]),
      {label:ru?'Вернуть вкладку · Ctrl+Shift+T':'Reopen tab · Ctrl+Shift+T',disabled:!this.closed.length,action:()=>void this.reopen()},
      {separator:true},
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
          for (const d of [...this.docs]) if (d !== doc && !d.pinned) await this.closeDoc(d)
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
    if(code==='KeyT'&&e.shiftKey)return handled(()=>void this.reopen())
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
