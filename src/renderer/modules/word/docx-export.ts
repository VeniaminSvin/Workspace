import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  FootnoteReferenceRun,
  Header,
  HeadingLevel,
  ImageRun,
  LeaderType,
  LevelFormat,
  LineRuleType,
  Packer,
  PageBreak,
  PageNumber,
  PageOrientation,
  Paragraph,
  ShadingType,
  Tab,
  TabStopType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  WidthType,
  type FileChild,
  type ParagraphChild,
  type IRunOptions
} from 'docx'
import { DEFAULT_FONT, DEFAULT_SIZE, PAGE_SIZES, type HeaderFooter, type PageSetup } from './model'
import type { PMJson } from './docx-import'

const TWIPS_MM = 56.6929
const PX_TWIPS = 15

export interface ExportOptions {
  setup: PageSetup
  title?: string
  /** страницы заголовков (из пагинации) для оглавления */
  headingPages?: number[]
  tocTitle?: string
}

interface Ctx {
  footnotes: Record<number, { children: Paragraph[] }>
  nFoot: number
  lists: { reference: string; levels: LevelSpec[] }[]
  contentW: number
  headingPages: number[]
  headingIdx: number
  allHeadings: { level: number; text: string }[]
  tocTitle: string
  nextRef: number
}

interface LevelSpec {
  format: (typeof LevelFormat)[keyof typeof LevelFormat]
  start: number
  bullet?: string
}

const ALIGN: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED
}

const HEADING = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6
]

const LIST_FORMAT: Record<string, (typeof LevelFormat)[keyof typeof LevelFormat]> = {
  '1': LevelFormat.DECIMAL,
  a: LevelFormat.LOWER_LETTER,
  A: LevelFormat.UPPER_LETTER,
  i: LevelFormat.LOWER_ROMAN,
  I: LevelFormat.UPPER_ROMAN
}

const BULLETS = ['•', '◦', '▪']

function hex(c: unknown): string | undefined {
  if (typeof c !== 'string') return undefined
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim())
  if (m) return m[1].toUpperCase()
  const short = /^#?([0-9a-f]{3})$/i.exec(c.trim())
  if (short) return short[1].split('').map((x) => x + x).join('').toUpperCase()
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/i.exec(c.trim())
  if (rgb) return [rgb[1], rgb[2], rgb[3]].map((n) => parseInt(n, 10).toString(16).padStart(2, '0')).join('').toUpperCase()
  return undefined
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function imageInfo(bytes: Uint8Array, mime: string): { w: number; h: number } | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    if (mime === 'image/png' && bytes.length > 24) return { w: dv.getUint32(16), h: dv.getUint32(20) }
    if (mime === 'image/gif') return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) }
    if (mime === 'image/jpeg') {
      let i = 2
      while (i < bytes.length) {
        if (bytes[i] !== 0xff) {
          i++
          continue
        }
        const marker = bytes[i + 1]
        const len = dv.getUint16(i + 2)
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { h: dv.getUint16(i + 5), w: dv.getUint16(i + 7) }
        i += 2 + len
      }
    }
    if (mime === 'image/bmp') return { w: dv.getInt32(18, true), h: Math.abs(dv.getInt32(22, true)) }
  } catch {
    return null
  }
  return null
}

/** Растеризует форматы, которые Word не понимает (webp, svg) */
async function rasterize(dataUrl: string): Promise<{ bytes: Uint8Array; w: number; h: number } | null> {
  try {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const w = img.naturalWidth || 300
    const h = img.naturalHeight || 200
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    c.getContext('2d')!.drawImage(img, 0, 0)
    const url = c.toDataURL('image/png')
    return { bytes: b64ToBytes(url.split(',')[1]), w, h }
  } catch {
    return null
  }
}

// ───────────── инлайн ─────────────

type RunOpts = { -readonly [K in keyof IRunOptions]: IRunOptions[K] }

function runOptions(marks: PMJson['marks']): { o: RunOpts; link: string | null } {
  const o: RunOpts = {}
  let link: string | null = null
  for (const m of marks ?? []) {
    switch (m.type) {
      case 'bold':
        o.bold = true
        break
      case 'italic':
        o.italics = true
        break
      case 'underline':
        o.underline = { type: UnderlineType.SINGLE }
        break
      case 'strike':
        o.strike = true
        break
      case 'subscript':
        o.subScript = true
        break
      case 'superscript':
        o.superScript = true
        break
      case 'highlight': {
        const c = hex(m.attrs?.color) ?? 'FFFF00'
        o.shading = { type: ShadingType.CLEAR, fill: c, color: 'auto' }
        break
      }
      case 'textStyle': {
        const a = m.attrs ?? {}
        const color = hex(a.color)
        if (color) o.color = color
        if (typeof a.fontFamily === 'string' && a.fontFamily) o.font = a.fontFamily.replace(/["']/g, '').split(',')[0].trim()
        if (typeof a.fontSize === 'string') {
          const pt = parseFloat(a.fontSize)
          if (Number.isFinite(pt)) o.size = Math.round(pt * 2)
        }
        break
      }
      case 'link':
        link = String(m.attrs?.href ?? '')
        break
    }
  }
  if (link) {
    if (!o.color) o.color = '0563C1'
    if (!o.underline) o.underline = { type: UnderlineType.SINGLE }
  }
  return { o, link }
}

async function inline(nodes: PMJson[] | undefined, ctx: Ctx): Promise<ParagraphChild[]> {
  const out: ParagraphChild[] = []
  for (const n of nodes ?? []) {
    if (n.type === 'text') {
      const { o: opts, link } = runOptions(n.marks)
      const runs: TextRun[] = []
      const parts = (n.text ?? '').split('\t')
      parts.forEach((part, i) => {
        if (i > 0) runs.push(new TextRun({ ...opts, children: [new Tab()] }))
        if (part) runs.push(new TextRun({ ...opts, text: part }))
      })
      if (link) out.push(new ExternalHyperlink({ link, children: runs }))
      else out.push(...runs)
    } else if (n.type === 'hardBreak') out.push(new TextRun({ break: 1 }))
    else if (n.type === 'footnote') {
      const id = ++ctx.nFoot
      const text = String(n.attrs?.text ?? '')
      ctx.footnotes[id] = {
        children: text.split('\n').map((line) => new Paragraph({ children: [new TextRun({ text: line })] }))
      }
      out.push(new FootnoteReferenceRun(id))
    } else if (n.type === 'image') {
      const run = await image(n)
      if (run) out.push(run)
    }
  }
  return out
}

async function image(n: PMJson): Promise<ImageRun | null> {
  const src = String(n.attrs?.src ?? '')
  const m = /^data:(image\/[a-z+.-]+);base64,(.*)$/i.exec(src)
  if (!m) return null
  let mime = m[1].toLowerCase()
  let bytes = b64ToBytes(m[2])
  let info = imageInfo(bytes, mime)
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/bmp'].includes(mime)) {
    const r = await rasterize(src)
    if (!r) return null
    bytes = r.bytes
    mime = 'image/png'
    info = { w: r.w, h: r.h }
  }
  const type = mime === 'image/jpeg' ? 'jpg' : (mime.split('/')[1] as 'png' | 'gif' | 'bmp')
  let w = Number(n.attrs?.width) || 0
  let h = Number(n.attrs?.height) || 0
  const ratio = info && info.w ? info.h / info.w : 0.66
  if (!w && !h) {
    w = info?.w ?? 300
    h = info?.h ?? 200
  } else if (!h) h = Math.round(w * ratio)
  else if (!w) w = Math.round(h / ratio)
  return new ImageRun({
    type,
    data: bytes,
    transformation: { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) },
    altText: { name: 'image', title: String(n.attrs?.alt ?? ''), description: String(n.attrs?.alt ?? '') }
  })
}

// ───────────── блоки ─────────────

interface ParaExtra {
  indentLeft?: number
  numbering?: { reference: string; level: number }
  border?: 'quote' | 'rule'
  style?: string
  keepLines?: boolean
}

async function paragraph(n: PMJson, ctx: Ctx, extra: ParaExtra = {}): Promise<Paragraph> {
  const a = n.attrs ?? {}
  const children = await inline(n.content, ctx)
  const spacing: { before?: number; after?: number; line?: number; lineRule?: (typeof LineRuleType)[keyof typeof LineRuleType] } = {}
  if (a.spaceBefore != null) spacing.before = Math.round(Number(a.spaceBefore) * 20)
  if (a.spaceAfter != null) spacing.after = Math.round(Number(a.spaceAfter) * 20)
  if (a.lineHeight != null) {
    spacing.line = Math.round(Number(a.lineHeight) * 240)
    spacing.lineRule = LineRuleType.AUTO
  }
  const indent: { left?: number; firstLine?: number; hanging?: number } = {}
  if (!extra.numbering) {
    const left = Number(a.indent) || 0
    if (left || extra.indentLeft) indent.left = Math.round((left + (extra.indentLeft ?? 0)) * 20)
    const first = Number(a.firstLine) || 0
    if (first > 0) indent.firstLine = Math.round(first * 20)
    else if (first < 0) indent.hanging = Math.round(-first * 20)
  }
  const level = n.type === 'heading' ? Math.min(6, Math.max(1, Number(a.level) || 1)) : 0
  return new Paragraph({
    children,
    alignment: ALIGN[String(a.textAlign ?? '')],
    heading: level ? HEADING[level - 1] : undefined,
    spacing: Object.keys(spacing).length ? spacing : undefined,
    indent: Object.keys(indent).length ? indent : undefined,
    numbering: extra.numbering,
    style: extra.style,
    border:
      extra.border === 'quote'
        ? { left: { style: BorderStyle.SINGLE, size: 12, color: 'AAAAAA', space: 8 } }
        : extra.border === 'rule'
          ? { bottom: { style: BorderStyle.SINGLE, size: 6, color: '999999', space: 1 } }
          : undefined
  })
}

function collectLevels(node: PMJson, level: number, levels: LevelSpec[]): void {
  if (!levels[level]) {
    if (node.type === 'bulletList') levels[level] = { format: LevelFormat.BULLET, start: 1, bullet: BULLETS[level % BULLETS.length] }
    else levels[level] = { format: LIST_FORMAT[String(node.attrs?.type ?? '1')] ?? LevelFormat.DECIMAL, start: Number(node.attrs?.start) || 1 }
  }
  for (const item of node.content ?? []) {
    for (const c of item.content ?? []) if (c.type === 'bulletList' || c.type === 'orderedList') collectLevels(c, level + 1, levels)
  }
}

async function list(node: PMJson, ctx: Ctx, out: FileChild[]): Promise<void> {
  const levels: LevelSpec[] = []
  collectLevels(node, 0, levels)
  for (let i = 0; i < 9; i++) {
    if (!levels[i]) levels[i] = { format: LevelFormat.BULLET, start: 1, bullet: BULLETS[i % BULLETS.length] }
  }
  const reference = `list-${++ctx.nextRef}`
  ctx.lists.push({ reference, levels })
  const walk = async (l: PMJson, level: number): Promise<void> => {
    for (const item of l.content ?? []) {
      for (const c of item.content ?? []) {
        if (c.type === 'bulletList' || c.type === 'orderedList') await walk(c, level + 1)
        else if (c.type === 'paragraph' || c.type === 'heading') out.push(await paragraph(c, ctx, { numbering: { reference, level } }))
        else out.push(...(await blocks([c], ctx)))
      }
    }
  }
  await walk(node, 0)
}

async function table(node: PMJson, ctx: Ctx): Promise<Table> {
  const rows = node.content ?? []
  const first = rows[0]?.content ?? []
  let grid: number[] = []
  let ok = true
  for (const cell of first) {
    const cw = cell.attrs?.colwidth as number[] | null | undefined
    const span = Number(cell.attrs?.colspan) || 1
    if (cw && cw.length === span) grid.push(...cw.map((w) => w * PX_TWIPS))
    else {
      ok = false
      for (let i = 0; i < span; i++) grid.push(0)
    }
  }
  if (!ok || !grid.length) {
    const n = Math.max(1, grid.length)
    grid = Array.from({ length: n }, () => Math.floor(ctx.contentW / n))
  }
  const total = grid.reduce((s, w) => s + w, 0)
  if (total > ctx.contentW * 1.02) grid = grid.map((w) => Math.floor((w * ctx.contentW) / total))

  const trs: TableRow[] = []
  for (const row of rows) {
    const cells: TableCell[] = []
    let col = 0
    let header = false
    for (const cell of row.content ?? []) {
      const span = Number(cell.attrs?.colspan) || 1
      const rowSpan = Number(cell.attrs?.rowspan) || 1
      if (cell.type === 'tableHeader') header = true
      const width = grid.slice(col, col + span).reduce((s, w) => s + w, 0)
      col += span
      const bg = hex(cell.attrs?.background)
      const none = { style: BorderStyle.NONE, size: 0, color: 'auto' }
      const kids = await blocks(cell.content ?? [], ctx)
      cells.push(
        new TableCell({
          children: kids.length ? (kids as Paragraph[]) : [new Paragraph({})],
          columnSpan: span > 1 ? span : undefined,
          rowSpan: rowSpan > 1 ? rowSpan : undefined,
          width: { size: Math.round(width), type: WidthType.DXA },
          shading: bg ? { type: ShadingType.CLEAR, fill: bg, color: 'auto' } : undefined,
          borders: cell.attrs?.noBorder ? { top: none, bottom: none, left: none, right: none } : undefined
        })
      )
    }
    trs.push(new TableRow({ children: cells, tableHeader: header || undefined }))
  }
  return new Table({ rows: trs, columnWidths: grid.map(Math.round), width: { size: Math.round(grid.reduce((s, w) => s + w, 0)), type: WidthType.DXA } })
}

function tocBlocks(node: PMJson, ctx: Ctx): Paragraph[] {
  const max = Number(node.attrs?.levels) || 3
  const out: Paragraph[] = [new Paragraph({ style: 'TOCHeading', children: [new TextRun({ text: ctx.tocTitle, bold: true, size: 32 })], spacing: { after: 120 } })]
  ctx.allHeadings.forEach((h, i) => {
    if (h.level > max || !h.text.trim()) return
    const page = ctx.headingPages[i]
    out.push(
      new Paragraph({
        style: `TOC${Math.min(h.level, 3)}`,
        tabStops: [{ type: TabStopType.RIGHT, position: ctx.contentW, leader: LeaderType.DOT }],
        indent: { left: (h.level - 1) * 280 },
        spacing: { after: 60 },
        children: [new TextRun({ text: h.text }), new TextRun({ children: [new Tab()] }), new TextRun({ text: page ? String(page) : '' })]
      })
    )
  })
  return out
}

async function blocks(nodes: PMJson[], ctx: Ctx): Promise<FileChild[]> {
  const out: FileChild[] = []
  for (const n of nodes) {
    switch (n.type) {
      case 'paragraph':
        out.push(await paragraph(n, ctx))
        break
      case 'heading':
        ctx.headingIdx++
        out.push(await paragraph(n, ctx))
        break
      case 'bulletList':
      case 'orderedList':
        await list(n, ctx, out)
        break
      case 'blockquote':
        for (const c of n.content ?? []) {
          if (c.type === 'paragraph' || c.type === 'heading') out.push(await paragraph(c, ctx, { indentLeft: 28, border: 'quote' }))
          else out.push(...(await blocks([c], ctx)))
        }
        break
      case 'codeBlock': {
        const text = (n.content ?? []).map((c) => c.text ?? '').join('')
        for (const line of text.split('\n')) {
          out.push(new Paragraph({ spacing: { after: 0 }, shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' }, children: [new TextRun({ text: line, font: 'Consolas', size: 20 })] }))
        }
        break
      }
      case 'horizontalRule':
        out.push(await paragraph({ type: 'paragraph' }, ctx, { border: 'rule' }))
        break
      case 'pageBreak':
        out.push(new Paragraph({ children: [new PageBreak()] }))
        break
      case 'toc':
        out.push(...tocBlocks(n, ctx))
        break
      case 'table':
        out.push(await table(n, ctx))
        break
    }
  }
  return out
}

function collectHeadings(doc: PMJson): { level: number; text: string }[] {
  const out: { level: number; text: string }[] = []
  const walk = (n: PMJson): void => {
    if (n.type === 'heading') out.push({ level: Number(n.attrs?.level) || 1, text: (n.content ?? []).map((c) => c.text ?? '').join('') })
    n.content?.forEach(walk)
  }
  walk(doc)
  return out
}

// ───────────── колонтитулы ─────────────

function hfChildren(hf: HeaderFooter): ParagraphChild[] {
  const parts = (s: string): TextRun => {
    const kids: (string | (typeof PageNumber)[keyof typeof PageNumber])[] = []
    s.split(/(\{page\}|\{pages\})/).forEach((p) => {
      if (p === '{page}') kids.push(PageNumber.CURRENT)
      else if (p === '{pages}') kids.push(PageNumber.TOTAL_PAGES)
      else if (p) kids.push(p)
    })
    return new TextRun({ children: kids, size: 18, color: '666666' })
  }
  return [parts(hf.left), new TextRun({ children: [new Tab()] }), parts(hf.center), new TextRun({ children: [new Tab()] }), parts(hf.right)]
}

function hfBlock(hf: HeaderFooter, contentW: number): Paragraph | null {
  if (!hf.left && !hf.center && !hf.right) return null
  return new Paragraph({
    tabStops: [
      { type: TabStopType.CENTER, position: Math.round(contentW / 2) },
      { type: TabStopType.RIGHT, position: contentW }
    ],
    children: hfChildren(hf)
  })
}

// ───────────── документ ─────────────

export async function exportDocx(doc: PMJson, opts: ExportOptions): Promise<Uint8Array> {
  const { setup } = opts
  const [pw, ph] = PAGE_SIZES[setup.size]
  const pageWmm = setup.landscape ? ph : pw
  const contentW = Math.round((pageWmm - setup.margins.left - setup.margins.right) * TWIPS_MM)

  const ctx: Ctx = {
    footnotes: {},
    nFoot: 0,
    lists: [],
    contentW,
    headingPages: opts.headingPages ?? [],
    headingIdx: 0,
    allHeadings: collectHeadings(doc),
    tocTitle: opts.tocTitle ?? 'Contents',
    nextRef: 0
  }

  const children = await blocks(doc.content ?? [], ctx)
  if (!children.length) children.push(new Paragraph({}))

  const header = hfBlock(setup.header, ctx.contentW)
  const footer = hfBlock(setup.footer, ctx.contentW)
  const m = setup.margins

  const heading = (size: number, italic = false): { run: IRunOptions; paragraph: { spacing: { before: number; after: number } } } => ({
    run: { bold: true, size, italics: italic, font: DEFAULT_FONT },
    paragraph: { spacing: { before: 240, after: 80 } }
  })

  const file = new Document({
    creator: 'Workspace',
    title: opts.title ?? '',
    styles: {
      default: {
        document: {
          run: { font: DEFAULT_FONT, size: DEFAULT_SIZE * 2 },
          paragraph: { spacing: { after: 160, line: 276, lineRule: LineRuleType.AUTO } }
        },
        heading1: heading(40),
        heading2: heading(32),
        heading3: heading(26),
        heading4: heading(22),
        heading5: heading(22, true),
        heading6: heading(22, true)
      },
      paragraphStyles: [
        { id: 'TOCHeading', name: 'TOC Heading', basedOn: 'Normal', next: 'Normal' },
        { id: 'TOC1', name: 'toc 1', basedOn: 'Normal', next: 'Normal' },
        { id: 'TOC2', name: 'toc 2', basedOn: 'Normal', next: 'Normal' },
        { id: 'TOC3', name: 'toc 3', basedOn: 'Normal', next: 'Normal' }
      ]
    },
    numbering: {
      config: ctx.lists.map((l) => ({
        reference: l.reference,
        levels: l.levels.slice(0, 9).map((spec, i) => ({
          level: i,
          format: spec.format,
          text: spec.format === LevelFormat.BULLET ? (spec.bullet ?? '•') : `%${i + 1}.`,
          start: spec.start,
          alignment: AlignmentType.LEFT,
          style: { paragraph: { indent: { left: 720 + i * 360, hanging: 360 } } }
        }))
      }))
    },
    footnotes: ctx.footnotes,
    sections: [
      {
        properties: {
          page: {
            size: { width: Math.round(pw * TWIPS_MM), height: Math.round(ph * TWIPS_MM), orientation: setup.landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
            margin: { top: Math.round(m.top * TWIPS_MM), right: Math.round(m.right * TWIPS_MM), bottom: Math.round(m.bottom * TWIPS_MM), left: Math.round(m.left * TWIPS_MM) }
          }
        },
        headers: header ? { default: new Header({ children: [header] }) } : undefined,
        footers: footer ? { default: new Footer({ children: [footer] }) } : undefined,
        children
      }
    ]
  })
  return new Uint8Array(await Packer.toArrayBuffer(file))
}
