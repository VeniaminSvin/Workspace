export type DocKind = 'start' | 'word' | 'excel' | 'pdf' | 'text' | 'vector'

export interface SavedSignature {
  id: string
  name: string
  dataUrl: string
  width: number
  height: number
}

export interface Settings {
  lang: 'ru' | 'en'
  theme: 'light' | 'dark' | 'system'
  hints: boolean
  recent: string[]
  signatures: SavedSignature[]
  bounds?: { x: number; y: number; width: number; height: number }
  maximized?: boolean
  pdfSidebar?: boolean
}

export interface SessionDoc {
  id: string
  kind: DocKind
  path: string | null
  title: string
  dirty: boolean
  pane: 0 | 1
  hasRecovery: boolean
}

export interface SessionData {
  docs: SessionDoc[]
  active: [string | null, string | null]
  split: boolean
}

export interface FileFilter {
  name: string
  extensions: string[]
}

export const EXT_KIND: Record<string, DocKind> = {
  docx: 'word',
  xlsx: 'excel',
  xls: 'excel',
  csv: 'excel',
  pdf: 'pdf',
  txt: 'text',
  md: 'text',
  svg: 'vector'
}

export const SUPPORTED_EXTS = Object.keys(EXT_KIND)
