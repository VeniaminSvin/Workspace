import { Extension } from '@tiptap/core'

const TYPES = ['paragraph', 'heading']

type Fmt = {
  lineHeight?: number | null
  spaceBefore?: number | null
  spaceAfter?: number | null
  indent?: number | null
  firstLine?: number | null
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    paragraphFormat: {
      setParagraphFormat: (fmt: Fmt) => ReturnType
      changeIndent: (deltaPt: number) => ReturnType
    }
  }
}

function num(v: string | null | undefined): number | null {
  if (!v) return null
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : null
}

/** Междустрочный интервал, отступы абзаца и интервалы до/после (в пунктах) */
export const ParagraphFormat = Extension.create({
  name: 'paragraphFormat',

  addGlobalAttributes() {
    return [
      {
        types: TYPES,
        attributes: {
          lineHeight: {
            default: null,
            parseHTML: (el) => {
              const v = el.style.lineHeight
              return v && !/[a-z%]/i.test(v) ? num(v) : null
            },
            renderHTML: (a) => (a.lineHeight ? { style: `line-height:${a.lineHeight}` } : {})
          },
          spaceBefore: {
            default: null,
            parseHTML: (el) => (el.style.marginTop.endsWith('pt') ? num(el.style.marginTop) : null),
            renderHTML: (a) => (a.spaceBefore != null ? { style: `margin-top:${a.spaceBefore}pt` } : {})
          },
          spaceAfter: {
            default: null,
            parseHTML: (el) => (el.style.marginBottom.endsWith('pt') ? num(el.style.marginBottom) : null),
            renderHTML: (a) => (a.spaceAfter != null ? { style: `margin-bottom:${a.spaceAfter}pt` } : {})
          },
          indent: {
            default: null,
            parseHTML: (el) => (el.style.marginLeft.endsWith('pt') ? num(el.style.marginLeft) : null),
            renderHTML: (a) => (a.indent ? { style: `margin-left:${a.indent}pt` } : {})
          },
          firstLine: {
            default: null,
            parseHTML: (el) => (el.style.textIndent.endsWith('pt') ? num(el.style.textIndent) : null),
            renderHTML: (a) => (a.firstLine ? { style: `text-indent:${a.firstLine}pt` } : {})
          }
        }
      }
    ]
  },

  addKeyboardShortcuts() {
    const inList = (): boolean => this.editor.isActive('listItem')
    const inTable = (): boolean => this.editor.isActive('table')
    return {
      Tab: () => {
        if (inTable()) return false
        if (inList()) return this.editor.commands.sinkListItem('listItem')
        const { selection } = this.editor.state
        if (selection.empty && selection.$from.parentOffset === 0 && selection.$from.parent.content.size > 0) return this.editor.commands.changeIndent(36)
        return this.editor.commands.insertContent('\t')
      },
      'Shift-Tab': () => {
        if (inTable()) return false
        if (inList()) return this.editor.commands.liftListItem('listItem')
        this.editor.commands.changeIndent(-36)
        return true
      }
    }
  },

  addCommands() {
    return {
      setParagraphFormat:
        (fmt) =>
        ({ state, tr, dispatch }) => {
          const { from, to } = state.selection
          let changed = false
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (!TYPES.includes(node.type.name)) return
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...fmt })
            changed = true
          })
          if (changed && dispatch) dispatch(tr)
          return changed
        },
      changeIndent:
        (delta) =>
        ({ state, tr, dispatch }) => {
          const { from, to } = state.selection
          let changed = false
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (!TYPES.includes(node.type.name)) return
            const cur = (node.attrs.indent as number | null) ?? 0
            const next = Math.max(0, Math.min(360, cur + delta))
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: next || null })
            changed = true
          })
          if (changed && dispatch) dispatch(tr)
          return changed
        }
    }
  }
})
