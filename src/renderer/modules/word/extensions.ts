import type { AnyExtension } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TextStyleKit } from '@tiptap/extension-text-style'
import { Highlight } from '@tiptap/extension-highlight'
import { TextAlign } from '@tiptap/extension-text-align'
import { Subscript } from '@tiptap/extension-subscript'
import { Superscript } from '@tiptap/extension-superscript'
import { Image } from '@tiptap/extension-image'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { ParagraphFormat } from './ext/format'
import { Footnote, PageBreak } from './ext/blocks'
import { Toc } from './ext/toc'
import { SearchExt } from './ext/search'
import { Pagination } from './ext/pagination'

function cellAttrs(): Record<string, unknown> {
  return {
    background: {
      default: null,
      parseHTML: (el: HTMLElement) => el.style.backgroundColor || el.getAttribute('data-bg') || null,
      renderHTML: (a: Record<string, unknown>) => (a.background ? { style: `background-color:${a.background}`, 'data-bg': String(a.background) } : {})
    },
    noBorder: {
      default: false,
      parseHTML: (el: HTMLElement) => el.hasAttribute('data-nb'),
      renderHTML: (a: Record<string, unknown>) => (a.noBorder ? { 'data-nb': 'true' } : {})
    }
  }
}

const Cell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttrs() }
  }
})

const HeaderCell = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttrs() }
  }
})

export function buildExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer nofollow' } }
    }),
    TextStyleKit.configure({ lineHeight: false }),
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Subscript,
    Superscript,
    Image.configure({
      inline: true,
      allowBase64: true,
      resize: { enabled: true, minWidth: 24, minHeight: 24, alwaysPreserveAspectRatio: true, directions: ['bottom-right', 'bottom-left', 'top-right', 'top-left'] }
    }),
    Table.configure({ resizable: true, cellMinWidth: 40 }),
    TableRow,
    Cell,
    HeaderCell,
    ParagraphFormat,
    PageBreak,
    Footnote,
    Toc,
    SearchExt,
    Pagination
  ]
}
