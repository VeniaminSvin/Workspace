import { Node, mergeAttributes, type Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'

export interface TocEntry {
  level: number
  text: string
  pos: number
  page: number | null
}

export interface TocStorage {
  views: Set<() => void>
  /** номера страниц заголовков в порядке следования в документе (заполняется пагинацией) */
  pages: number[]
  title: string
  refresh(): void
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    toc: { insertToc: () => ReturnType }
  }
  interface Storage {
    toc: TocStorage
  }
}

export function collectHeadings(doc: PMNode, maxLevel: number, pages: number[]): TocEntry[] {
  const out: TocEntry[] = []
  let idx = 0
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const level = node.attrs.level as number
      if (level <= maxLevel && node.textContent.trim()) {
        out.push({ level, text: node.textContent, pos, page: pages[idx] ?? null })
      }
      idx++
    }
    return true
  })
  return out
}

export function buildTocElement(entries: TocEntry[], title: string, onClick?: (e: TocEntry) => void): HTMLElement {
  const box = document.createElement('div')
  box.className = 'toc'
  box.contentEditable = 'false'
  const head = document.createElement('div')
  head.className = 'toc-title'
  head.textContent = title
  box.append(head)
  for (const e of entries) {
    const row = document.createElement('div')
    row.className = `toc-row l${e.level}`
    const label = document.createElement('span')
    label.className = 'toc-text'
    label.textContent = e.text
    const dots = document.createElement('span')
    dots.className = 'toc-dots'
    const page = document.createElement('span')
    page.className = 'toc-page'
    page.textContent = e.page != null ? String(e.page) : ''
    row.append(label, dots, page)
    if (onClick) row.addEventListener('click', () => onClick(e))
    box.append(row)
  }
  return box
}

export const Toc = Node.create<Record<string, never>, TocStorage>({
  name: 'toc',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return { levels: { default: 3 } }
  },

  addStorage() {
    return {
      views: new Set<() => void>(),
      pages: [],
      title: 'Contents',
      refresh() {
        this.views.forEach((fn) => fn())
      }
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-toc]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-toc': 'true', class: 'toc' })]
  },

  addCommands() {
    return {
      insertToc:
        () =>
        ({ commands }) =>
          commands.insertContent({ type: this.name })
    }
  },

  addNodeView() {
    const storage = this.storage
    const editor: Editor = this.editor
    return ({ node }) => {
      const dom = document.createElement('div')
      dom.className = 'toc-host'
      const render = (): void => {
        const entries = collectHeadings(editor.state.doc, node.attrs.levels as number, storage.pages)
        const box = buildTocElement(entries, storage.title, (e) => {
          editor.chain().focus().setTextSelection(e.pos + 1).scrollIntoView().run()
        })
        if (!entries.length) {
          const empty = document.createElement('div')
          empty.className = 'toc-empty'
          empty.textContent = '—'
          box.append(empty)
        }
        dom.replaceChildren(box)
      }
      storage.views.add(render)
      render()
      return {
        dom,
        update: (n) => n.type.name === 'toc',
        stopEvent: () => false,
        ignoreMutation: () => true,
        destroy: () => storage.views.delete(render)
      }
    }
  }
})
