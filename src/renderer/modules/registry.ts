import type { DocKind } from '../../shared/types'
import type { Editor } from '../core/editor'

export async function createEditor(kind: DocKind): Promise<Editor> {
  switch (kind) {
    case 'pdf': {
      const m = await import('./pdf/pdf-editor')
      return new m.PdfEditor()
    }
    case 'word': {
      const m = await import('./word/word-editor')
      return new m.WordEditor()
    }
    case 'excel': {
      const m = await import('./excel/excel-editor')
      return new m.ExcelEditor()
    }
    case 'text': {
      const m = await import('./text/text-editor')
      return new m.TextEditor()
    }
    case 'vector': {
      const m = await import('./vector/vector-editor')
      return new m.VectorEditor()
    }
    default: {
      const m = await import('./placeholder')
      return new m.PlaceholderEditor(kind)
    }
  }
}
