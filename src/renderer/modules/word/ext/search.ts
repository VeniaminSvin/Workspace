import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'

export interface Match {
  from: number
  to: number
}

export interface SearchState {
  term: string
  caseSensitive: boolean
  wholeWord: boolean
  matches: Match[]
  current: number
}

export const searchKey = new PluginKey<SearchState>('wsSearch')

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    wsSearch: {
      setSearch: (opts: { term: string; caseSensitive?: boolean; wholeWord?: boolean }) => ReturnType
      searchNext: (dir?: 1 | -1) => ReturnType
      replaceCurrent: (text: string) => ReturnType
      replaceAllMatches: (text: string) => ReturnType
      clearSearch: () => ReturnType
    }
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function findMatches(doc: PMNode, term: string, caseSensitive: boolean, wholeWord: boolean): Match[] {
  if (!term) return []
  const body = escapeRe(term)
  const src = wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body
  const re = new RegExp(src, caseSensitive ? 'gu' : 'giu')
  const out: Match[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    let text = ''
    const map: number[] = []
    node.forEach((child, offset) => {
      if (child.isText) {
        for (let i = 0; i < child.text!.length; i++) {
          text += child.text![i]
          map.push(pos + 1 + offset + i)
        }
      } else {
        text += '\uFFFC'
        map.push(pos + 1 + offset)
      }
    })
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      if (!m[0].length) {
        re.lastIndex++
        continue
      }
      out.push({ from: map[m.index], to: map[m.index + m[0].length - 1] + 1 })
    }
    return false
  })
  return out
}

function recompute(state: EditorState | { doc: PMNode }, prev: SearchState): SearchState {
  const matches = findMatches(state.doc, prev.term, prev.caseSensitive, prev.wholeWord)
  return { ...prev, matches, current: matches.length ? Math.min(Math.max(prev.current, 0), matches.length - 1) : -1 }
}

export const emptySearch: SearchState = { term: '', caseSensitive: false, wholeWord: false, matches: [], current: -1 }

function select(state: EditorState, tr: Transaction, m: Match): Transaction {
  return tr.setSelection(TextSelection.create(state.doc, m.from, m.to)).scrollIntoView()
}

export const SearchExt = Extension.create({
  name: 'wsSearch',

  addProseMirrorPlugins() {
    return [
      new Plugin<SearchState>({
        key: searchKey,
        state: {
          init: () => emptySearch,
          apply(tr, value, _old, newState) {
            const meta = tr.getMeta(searchKey) as Partial<SearchState> | undefined
            if (meta) return recompute(newState, { ...value, ...meta })
            if (tr.docChanged && value.term) return recompute(newState, value)
            return value
          }
        },
        props: {
          decorations(state) {
            const s = searchKey.getState(state)
            if (!s || !s.matches.length) return null
            return DecorationSet.create(
              state.doc,
              s.matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === s.current ? 'search-hit current' : 'search-hit' }))
            )
          }
        }
      })
    ]
  },

  addCommands() {
    return {
      setSearch:
        (opts) =>
        ({ tr, dispatch, state }) => {
          if (dispatch) {
            const cur = searchKey.getState(state)
            const caret = state.selection.from
            const matches = findMatches(state.doc, opts.term, !!opts.caseSensitive, !!opts.wholeWord)
            let current = matches.findIndex((m) => m.from >= caret)
            if (current < 0) current = matches.length ? 0 : -1
            tr.setMeta(searchKey, {
              term: opts.term,
              caseSensitive: !!opts.caseSensitive,
              wholeWord: !!opts.wholeWord,
              current: cur && cur.term === opts.term ? cur.current : current
            })
            dispatch(tr)
          }
          return true
        },
      searchNext:
        (dir = 1) =>
        ({ tr, dispatch, state }) => {
          const s = searchKey.getState(state)
          if (!s || !s.matches.length) return false
          const next = (s.current + dir + s.matches.length) % s.matches.length
          if (dispatch) {
            tr.setMeta(searchKey, { current: next })
            select(state, tr, s.matches[next])
            dispatch(tr)
          }
          return true
        },
      replaceCurrent:
        (text) =>
        ({ tr, dispatch, state }) => {
          const s = searchKey.getState(state)
          if (!s || s.current < 0) return false
          const m = s.matches[s.current]
          if (dispatch) {
            if (text) tr.replaceWith(m.from, m.to, state.schema.text(text))
            else tr.delete(m.from, m.to)
            tr.setMeta(searchKey, { current: s.current })
            dispatch(tr)
          }
          return true
        },
      replaceAllMatches:
        (text) =>
        ({ tr, dispatch, state }) => {
          const s = searchKey.getState(state)
          if (!s || !s.matches.length) return false
          if (dispatch) {
            for (let i = s.matches.length - 1; i >= 0; i--) {
              const m = s.matches[i]
              if (text) tr.replaceWith(m.from, m.to, state.schema.text(text))
              else tr.delete(m.from, m.to)
            }
            dispatch(tr)
          }
          return true
        },
      clearSearch:
        () =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(searchKey, { term: '', matches: [], current: -1 }))
          return true
        }
    }
  }
})
