export type DocKind = 'start' | 'word' | 'excel' | 'pdf' | 'text' | 'vector'

export interface BrowserState {
  location:string
  search:string
  chosen:{path:string;format:string}[]
  converterOpen:boolean
  visual:boolean
  destination:string
}

export interface Transfer {
  browser?:BrowserState
  kind: DocKind
  insertX?: number
  path: string | null
  title: string
  dirty: boolean
  pinned: boolean
  data: Uint8Array | null
}

export interface Directory {
  path: string
  parent: string
  entries: { name:string; path:string; folder:boolean; modified?:number }[]
}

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
  starred?: string[]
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
  pinned?: boolean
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
