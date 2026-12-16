import { Node, mergeAttributes } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    pageBreak: { insertPageBreak: () => ReturnType }
    footnote: { insertFootnote: (text: string) => ReturnType }
  }
}

export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: 'div[data-page-break]' }, { tag: 'div', getAttrs: (el) => ((el as HTMLElement).style.pageBreakAfter === 'always' ? {} : false) }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-page-break': 'true', class: 'page-break' })]
  },
  addCommands() {
    return {
      insertPageBreak:
        () =>
        ({ commands }) =>
          commands.insertContent({ type: this.name })
    }
  }
})

export const Footnote = Node.create({
  name: 'footnote',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      text: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-footnote') ?? '',
        renderHTML: (a) => ({ 'data-footnote': a.text })
      }
    }
  },
  parseHTML() {
    return [{ tag: 'sup[data-footnote]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return ['sup', mergeAttributes(HTMLAttributes, { class: 'fn-ref' })]
  },
  addCommands() {
    return {
      insertFootnote:
        (text) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { text } })
    }
  },
  addProseMirrorPlugins() {
    const key = new PluginKey('footnotes')
    return [
      new Plugin({
        key,
        props: {
          decorations: (state) => {
            const items: string[] = []
            state.doc.descendants((node) => {
              if (node.type.name === 'footnote') items.push(node.attrs.text as string)
              return true
            })
            if (!items.length) return null
            const widget = Decoration.widget(
              state.doc.content.size,
              () => {
                const box = document.createElement('div')
                box.className = 'fn-list'
                box.contentEditable = 'false'
                items.forEach((text, i) => {
                  const row = document.createElement('div')
                  row.className = 'fn-item'
                  row.dataset.fnIndex = String(i)
                  const n = document.createElement('sup')
                  n.textContent = String(i + 1)
                  row.append(n, document.createTextNode(' ' + (text || '…')))
                  box.append(row)
                })
                return box
              },
              { side: 1, key: 'fn:' + items.join('\u0001') }
            )
            return DecorationSet.create(state.doc, [widget])
          }
        }
      })
    ]
  }
})
