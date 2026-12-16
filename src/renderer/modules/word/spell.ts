import type { Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

const WORD = /(?<![\p{L}\p{N}_])[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*(?![\p{L}\p{N}_])/gu
const STORE = 'ws.spell.words'
const dictBase = (): string => new URL('./dict/', document.baseURI).href

function skip(word: string): boolean {
  return word.length < 2 || (word === word.toUpperCase() && word !== word.toLowerCase())
}

interface Attached {
  key: PluginKey<DecorationSet>
  plugin: Plugin
  view: () => EditorView | null
}

export class SpellChecker {
  private worker?: Worker
  private seq = 0
  private waiting = new Map<number, (v: unknown) => void>()
  private ready?: Promise<void>
  private cache = new Map<string, boolean>()
  private attached = new Map<Editor, Attached>()
  private personal: string[] = []

  constructor() {
    try {
      this.personal = JSON.parse(localStorage.getItem(STORE) ?? '[]') as string[]
    } catch {
      this.personal = []
    }
  }

  private call<T>(msg: Record<string, unknown>): Promise<T> {
    if (!this.worker) {
      this.worker = new Worker(new URL('./spell-worker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (e: MessageEvent<{ id: number; data: unknown }>) => {
        this.waiting.get(e.data.id)?.(e.data.data)
        this.waiting.delete(e.data.id)
      }
    }
    const id = ++this.seq
    return new Promise<T>((resolve) => {
      this.waiting.set(id, resolve as (v: unknown) => void)
      this.worker!.postMessage({ id, ...msg })
    })
  }

  private ensure(): Promise<void> {
    this.ready ??= (async () => {
      for (const lang of ['en', 'ru']) {
        const [aff, dic] = await Promise.all(['aff', 'dic'].map((ext) => fetch(`${dictBase()}${lang}.${ext}`).then((r) => r.text())))
        await this.call({ type: 'load', lang, aff, dic })
      }
      for (const w of this.personal) await this.call({ type: 'add', word: w })
    })().catch((err) => {
      this.ready = undefined
      throw err
    })
    return this.ready
  }

  async attach(editor: Editor): Promise<void> {
    if (this.attached.has(editor)) return
    await this.ensure()
    if (editor.isDestroyed || this.attached.has(editor)) return
    const key = new PluginKey<DecorationSet>(`spell-${this.attached.size}-${Date.now()}`)
    let view: EditorView | null = null
    let timer = 0
    let unknown = new Set<string>()

    const build = (doc: import('@tiptap/pm/model').Node): DecorationSet => {
      const decos: Decoration[] = []
      unknown = new Set()
      doc.descendants((node, pos) => {
        if (!node.isTextblock) return true
        if (node.type.spec.code) return false
        let s = ''
        node.forEach((ch) => {
          s += ch.isText ? ch.text : '\0'.repeat(ch.nodeSize)
        })
        for (const m of s.matchAll(WORD)) {
          const w = m[0].replace(/’/g, "'")
          if (skip(w)) continue
          const ok = this.cache.get(w)
          if (ok === undefined) unknown.add(w)
          else if (!ok) decos.push(Decoration.inline(pos + 1 + m.index!, pos + 1 + m.index! + m[0].length, { class: 'misspelled' }))
        }
        return false
      })
      return DecorationSet.create(doc, decos)
    }

    const flush = async (): Promise<void> => {
      if (!unknown.size || !view) return
      const words = [...unknown]
      const bad = new Set(await this.call<string[]>({ type: 'check', words }))
      for (const w of words) this.cache.set(w, !bad.has(w))
      if (view && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, 'refresh'))
    }

    const plugin = new Plugin<DecorationSet>({
      key,
      state: {
        init: (_c, state) => build(state.doc),
        apply: (tr, old, _o, state) => (tr.docChanged || tr.getMeta(key) ? build(state.doc) : old)
      },
      props: { decorations: (state) => key.getState(state) },
      view: (v) => {
        view = v
        const kick = (): void => {
          window.clearTimeout(timer)
          timer = window.setTimeout(() => void flush(), 350)
        }
        kick()
        return {
          update: (nv, prev) => {
            if (!nv.state.doc.eq(prev.doc)) kick()
          },
          destroy: () => {
            window.clearTimeout(timer)
            view = null
          }
        }
      }
    })
    this.attached.set(editor, { key, plugin, view: () => view })
    editor.registerPlugin(plugin)
  }

  detach(editor: Editor | undefined): void {
    if (!editor) return
    const a = this.attached.get(editor)
    if (!a) return
    this.attached.delete(editor)
    if (!editor.isDestroyed) editor.unregisterPlugin(a.key)
  }

  async suggest(word: string): Promise<string[]> {
    await this.ensure()
    return this.call<string[]>({ type: 'suggest', word })
  }

  async addWord(word: string): Promise<void> {
    const lower = word.toLowerCase()
    if (!this.personal.includes(lower)) {
      this.personal.push(lower)
      localStorage.setItem(STORE, JSON.stringify(this.personal))
    }
    await this.call({ type: 'add', word })
    for (const k of this.cache.keys()) if (k.toLowerCase() === lower) this.cache.set(k, true)
    for (const a of this.attached.values()) {
      const v = a.view()
      if (v && !v.isDestroyed) v.dispatch(v.state.tr.setMeta(a.key, 'refresh'))
    }
  }
}

export const spellChecker = new SpellChecker()
