import JSZip from 'jszip'
import { DEFAULT_FONT, DEFAULT_SIZE, guessPageSize, defaultPageSetup, emptyHF, type HeaderFooter, type PageSetup } from './model'

// Собственный импортёр .docx → JSON документа ProseMirror.
// Поддерживается основное: стили, шрифты, абзацы, списки, таблицы, картинки, ссылки, сноски, разрывы, колонтитулы.

export interface PMJson {
  type: string
  attrs?: Record<string, unknown>
  content?: PMJson[]
  marks?: { type: string; attrs?: Record<string, unknown> }[]
  text?: string
}

export interface DocxImport {
  doc: PMJson
  setup: PageSetup
  /** ключи типов элементов, которые не удалось сохранить */
  warnings: string[]
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

const HIGHLIGHT: Record<string, string> = {
  yellow: '#ffff00',
  green: '#00ff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  blue: '#0000ff',
  red: '#ff0000',
  darkBlue: '#000080',
  darkCyan: '#008080',
  darkGreen: '#008000',
  darkMagenta: '#800080',
  darkRed: '#800000',
  darkYellow: '#808000',
  darkGray: '#808080',
  lightGray: '#c0c0c0',
  black: '#000000',
  white: '#ffffff'
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  webp: 'image/webp'
}

interface RPr {
  b?: boolean
  i?: boolean
  u?: boolean
  strike?: boolean
  color?: string
  sz?: number
  font?: string
  highlight?: string
  vert?: 'sub' | 'sup' | null
  caps?: boolean
}

interface PPr {
  jc?: string
  indL?: number
  indR?: number
  first?: number
  hanging?: number
  before?: number
  after?: number
  line?: number
  lineRule?: string
  numId?: string
  ilvl?: number
  outline?: number
  pageBreakBefore?: boolean
}

interface StyleDef {
  id: string
  name: string
  type: string
  basedOn?: string
  p: PPr
  r: RPr
  borders?: boolean
}

interface NumLevel {
  fmt: string
  start: number
}

// ───────────── XML-хелперы ─────────────

function attr(el: Element | null | undefined, name: string): string | null {
  if (!el) return null
  return el.getAttribute(`w:${name}`) ?? el.getAttributeNS(W, name)
}

function kids(el: Element | null | undefined, name: string): Element[] {
  if (!el) return []
  const out: Element[] = []
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === name) out.push(c)
  return out
}

function kid(el: Element | null | undefined, name: string): Element | null {
  if (!el) return null
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (c.localName === name) return c
  return null
}

function deep(el: Element | Document, name: string): Element[] {
  return Array.from(el.getElementsByTagNameNS('*', name))
}

function parseXml(text: string): Document {
  return new DOMParser().parseFromString(text, 'application/xml')
}

function on(el: Element | null): boolean | undefined {
  if (!el) return undefined
  const v = attr(el, 'val')
  return !(v === '0' || v === 'false' || v === 'off')
}

function twipsToPt(v: string | null | undefined): number | undefined {
  if (v == null || v === '') return undefined
  const n = parseFloat(v)
  return Number.isFinite(n) ? n / 20 : undefined
}

function hexColor(v: string | null): string | undefined {
  if (!v || v === 'auto') return undefined
  return /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : undefined
}

// ───────────── разбор свойств ─────────────

export class DocxReader {
  private zip!: JSZip
  private styles = new Map<string, StyleDef>()
  private defaultRPr: RPr = {}
  private defaultPPr: PPr = {}
  private defaultParaStyle = ''
  private nums = new Map<string, Map<number, NumLevel>>()
  private rels = new Map<string, { target: string; external: boolean }>()
  private footnotes = new Map<string, string>()
  private themeFonts = { major: '', minor: '' }
  private warn = new Set<string>()
  private mediaCache = new Map<string, string>()

  async read(bytes: Uint8Array): Promise<DocxImport> {
    this.zip = await JSZip.loadAsync(bytes)
    const docXml = await this.text('word/document.xml')
    if (!docXml) throw new Error('document.xml not found')

    await this.loadTheme()
    await this.loadStyles()
    await this.loadNumbering()
    this.rels = await this.loadRels('word/_rels/document.xml.rels')
    await this.loadFootnotes()

    const xml = parseXml(docXml)
    const body = deep(xml, 'body')[0]
    if (!body) throw new Error('empty body')

    const content = await this.blocks(body)
    const setup = await this.pageSetup(body)
    const doc: PMJson = { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] }
    return { doc, setup, warnings: [...this.warn] }
  }

  private async text(path: string): Promise<string | null> {
    const f = this.zip.file(path)
    return f ? f.async('string') : null
  }

  private async loadTheme(): Promise<void> {
    const t = await this.text('word/theme/theme1.xml')
    if (!t) return
    const pick = (kind: string): string => new RegExp(`<a:${kind}Font>\\s*<a:latin typeface="([^"]*)"`).exec(t)?.[1] ?? ''
    this.themeFonts = { major: pick('major'), minor: pick('minor') }
  }

  private async loadRels(path: string): Promise<Map<string, { target: string; external: boolean }>> {
    const out = new Map<string, { target: string; external: boolean }>()
    const t = await this.text(path)
    if (!t) return out
    for (const r of deep(parseXml(t), 'Relationship')) {
      out.set(r.getAttribute('Id') ?? '', { target: r.getAttribute('Target') ?? '', external: r.getAttribute('TargetMode') === 'External' })
    }
    return out
  }

  private fontOf(rf: Element | null): string | undefined {
    if (!rf) return undefined
    const theme = rf.getAttribute('w:asciiTheme') ?? rf.getAttribute('w:hAnsiTheme')
    if (theme) {
      const f = theme.startsWith('major') ? this.themeFonts.major : this.themeFonts.minor
      if (f) return f
    }
    return attr(rf, 'ascii') ?? attr(rf, 'hAnsi') ?? attr(rf, 'cs') ?? undefined
  }

  private rPr(el: Element | null): RPr {
    const r: RPr = {}
    if (!el) return r
    const b = on(kid(el, 'b'))
    if (b !== undefined) r.b = b
    const i = on(kid(el, 'i'))
    if (i !== undefined) r.i = i
    const s = on(kid(el, 'strike')) ?? on(kid(el, 'dstrike'))
    if (s !== undefined) r.strike = s
    const u = kid(el, 'u')
    if (u) r.u = attr(u, 'val') !== 'none'
    const c = hexColor(attr(kid(el, 'color'), 'val'))
    if (c) r.color = c
    const sz = attr(kid(el, 'sz'), 'val')
    if (sz) r.sz = parseFloat(sz) / 2
    const font = this.fontOf(kid(el, 'rFonts'))
    if (font) r.font = font
    const hl = attr(kid(el, 'highlight'), 'val')
    if (hl && hl !== 'none') r.highlight = HIGHLIGHT[hl] ?? undefined
    const shd = kid(el, 'shd')
    if (shd && !r.highlight) {
      const fill = hexColor(attr(shd, 'fill'))
      if (fill) r.highlight = fill
    }
    const va = attr(kid(el, 'vertAlign'), 'val')
    if (va) r.vert = va === 'subscript' ? 'sub' : va === 'superscript' ? 'sup' : null
    const caps = on(kid(el, 'caps'))
    if (caps !== undefined) r.caps = caps
    return r
  }

  private pPr(el: Element | null): PPr {
    const p: PPr = {}
    if (!el) return p
    const jc = attr(kid(el, 'jc'), 'val')
    if (jc) p.jc = jc
    const ind = kid(el, 'ind')
    if (ind) {
      p.indL = twipsToPt(attr(ind, 'left') ?? attr(ind, 'start'))
      p.indR = twipsToPt(attr(ind, 'right') ?? attr(ind, 'end'))
      p.first = twipsToPt(attr(ind, 'firstLine'))
      p.hanging = twipsToPt(attr(ind, 'hanging'))
    }
    const sp = kid(el, 'spacing')
    if (sp) {
      p.before = twipsToPt(attr(sp, 'before'))
      p.after = twipsToPt(attr(sp, 'after'))
      const line = attr(sp, 'line')
      if (line) {
        p.line = parseFloat(line)
        p.lineRule = attr(sp, 'lineRule') ?? 'auto'
      }
    }
    const num = kid(el, 'numPr')
    if (num) {
      const id = attr(kid(num, 'numId'), 'val')
      if (id !== null) p.numId = id
      const il = attr(kid(num, 'ilvl'), 'val')
      if (il !== null) p.ilvl = parseInt(il, 10)
    }
    const ol = attr(kid(el, 'outlineLvl'), 'val')
    if (ol !== null) p.outline = parseInt(ol, 10)
    if (on(kid(el, 'pageBreakBefore'))) p.pageBreakBefore = true
    return p
  }

  private async loadStyles(): Promise<void> {
    const t = await this.text('word/styles.xml')
    if (!t) return
    const xml = parseXml(t)
    const dd = deep(xml, 'docDefaults')[0]
    if (dd) {
      this.defaultRPr = this.rPr(kid(kid(dd, 'rPrDefault'), 'rPr'))
      this.defaultPPr = this.pPr(kid(kid(dd, 'pPrDefault'), 'pPr'))
    }
    for (const s of deep(xml, 'style')) {
      const id = attr(s, 'styleId')
      if (!id) continue
      const type = attr(s, 'type') ?? 'paragraph'
      const def: StyleDef = {
        id,
        name: attr(kid(s, 'name'), 'val') ?? id,
        type,
        basedOn: attr(kid(s, 'basedOn'), 'val') ?? undefined,
        p: this.pPr(kid(s, 'pPr')),
        r: this.rPr(kid(s, 'rPr'))
      }
      const tb = kid(kid(s, 'tblPr'), 'tblBorders')
      if (tb) def.borders = kids(tb, 'top').concat(kids(tb, 'insideH')).some((b) => !['nil', 'none'].includes(attr(b, 'val') ?? 'none'))
      if (type === 'paragraph' && attr(s, 'default') === '1') this.defaultParaStyle = id
      this.styles.set(id, def)
    }
  }

  private chain(id: string | undefined): StyleDef[] {
    const out: StyleDef[] = []
    const seen = new Set<string>()
    while (id && !seen.has(id)) {
      seen.add(id)
      const s = this.styles.get(id)
      if (!s) break
      out.unshift(s)
      id = s.basedOn
    }
    return out
  }

  private async loadNumbering(): Promise<void> {
    const t = await this.text('word/numbering.xml')
    if (!t) return
    const xml = parseXml(t)
    const abstract = new Map<string, Map<number, NumLevel>>()
    for (const a of deep(xml, 'abstractNum')) {
      const id = attr(a, 'abstractNumId')
      if (id === null) continue
      const levels = new Map<number, NumLevel>()
      for (const l of kids(a, 'lvl')) {
        const il = parseInt(attr(l, 'ilvl') ?? '0', 10)
        levels.set(il, { fmt: attr(kid(l, 'numFmt'), 'val') ?? 'decimal', start: parseInt(attr(kid(l, 'start'), 'val') ?? '1', 10) })
      }
      abstract.set(id, levels)
    }
    for (const n of deep(xml, 'num')) {
      const id = attr(n, 'numId')
      const aid = attr(kid(n, 'abstractNumId'), 'val')
      if (id === null || aid === null) continue
      const base = abstract.get(aid)
      if (!base) continue
      const levels = new Map(base)
      for (const o of kids(n, 'lvlOverride')) {
        const il = parseInt(attr(o, 'ilvl') ?? '0', 10)
        const so = attr(kid(o, 'startOverride'), 'val')
        const cur = levels.get(il)
        if (so && cur) levels.set(il, { ...cur, start: parseInt(so, 10) })
      }
      this.nums.set(id, levels)
    }
  }

  private async loadFootnotes(): Promise<void> {
    const t = await this.text('word/footnotes.xml')
    if (!t) return
    for (const f of deep(parseXml(t), 'footnote')) {
      const type = attr(f, 'type')
      if (type === 'separator' || type === 'continuationSeparator') continue
      const id = attr(f, 'id')
      if (id === null) continue
      const text = kids(f, 'p')
        .map((p) =>
          deep(p, 't')
            .map((x) => x.textContent ?? '')
            .join('')
            .trim()
        )
        .filter(Boolean)
        .join('\n')
      this.footnotes.set(id, text)
    }
  }

  // ───────────── страница и колонтитулы ─────────────

  private async pageSetup(body: Element): Promise<PageSetup> {
    const setup = defaultPageSetup()
    const sects = deep(body, 'sectPr')
    if (sects.length > 1) this.warn.add('sections')
    const sect = kid(body, 'sectPr') ?? sects[sects.length - 1]
    if (!sect) return setup
    const sz = kid(sect, 'pgSz')
    if (sz) {
      let w = parseFloat(attr(sz, 'w') ?? '11906') / 56.6929
      let h = parseFloat(attr(sz, 'h') ?? '16838') / 56.6929
      if (attr(sz, 'orient') === 'landscape' && w < h) [w, h] = [h, w]
      const g = guessPageSize(w, h)
      setup.size = g.size
      setup.landscape = g.landscape
    }
    const mar = kid(sect, 'pgMar')
    if (mar) {
      const mm = (n: string): number => Math.round((parseFloat(attr(mar, n) ?? '0') / 56.6929) * 10) / 10
      setup.margins = { top: mm('top') || 20, right: mm('right') || 20, bottom: mm('bottom') || 20, left: mm('left') || 25 }
    }
    for (const kind of ['header', 'footer'] as const) {
      const ref = kids(sect, `${kind}Reference`).find((r) => (attr(r, 'type') ?? 'default') === 'default')
      const rid = ref?.getAttribute('r:id')
      const target = rid ? this.rels.get(rid)?.target : null
      if (!target) continue
      const path = target.startsWith('/') ? target.slice(1) : `word/${target}`
      const t = await this.text(path)
      if (t) setup[kind] = this.headerFooter(parseXml(t))
    }
    return setup
  }

  private headerFooter(xml: Document): HeaderFooter {
    const hf = emptyHF()
    const root = xml.documentElement
    const paras = deep(root, 'p')
    const place = (slot: keyof HeaderFooter, text: string): void => {
      if (text) hf[slot] = hf[slot] ? `${hf[slot]} ${text}` : text
    }
    for (const p of paras) {
      const segs: string[] = ['']
      let fieldCode = ''
      let inField = false
      let skipResult = false
      const walk = (el: Element): void => {
        for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
          const n = c.localName
          if (n === 'tab' || n === 'ptab') segs.push('')
          else if (n === 'fldSimple') {
            const code = (attr(c, 'instr') ?? '').trim().toUpperCase()
            segs[segs.length - 1] += code.startsWith('PAGE') ? '{page}' : code.startsWith('NUMPAGES') ? '{pages}' : ''
          } else if (n === 'fldChar') {
            const type = attr(c, 'fldCharType')
            if (type === 'begin') {
              inField = true
              fieldCode = ''
              skipResult = false
            } else if (type === 'separate') {
              const code = fieldCode.trim().toUpperCase()
              if (code.startsWith('PAGE')) segs[segs.length - 1] += '{page}'
              else if (code.startsWith('NUMPAGES')) segs[segs.length - 1] += '{pages}'
              skipResult = true
              inField = false
            } else if (type === 'end') {
              inField = false
              skipResult = false
            }
          } else if (n === 'instrText') fieldCode += c.textContent ?? ''
          else if (n === 't') {
            if (!skipResult && !inField) segs[segs.length - 1] += c.textContent ?? ''
          } else if (n === 'r' || n === 'hyperlink' || n === 'smartTag' || n === 'sdt' || n === 'sdtContent') walk(c)
        }
      }
      walk(p)
      const jc = attr(kid(kid(p, 'pPr'), 'jc'), 'val')
      const parts = segs.map((s) => s.trim())
      if (parts.length >= 3) {
        place('left', parts[0])
        place('center', parts[1])
        place('right', parts.slice(2).join(' ').trim())
      } else if (parts.length === 2) {
        if (jc === 'center') {
          place('center', parts[0])
          place('right', parts[1])
        } else {
          place('left', parts[0])
          place('right', parts[1])
        }
      } else {
        place(jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : 'left', parts[0])
      }
    }
    return hf
  }

  // ───────────── блоки ─────────────

  private async blocks(parent: Element): Promise<PMJson[]> {
    const out: PMJson[] = []
    const lists = new ListBuilder(this.nums, out)
    let tocEmitted = false
    const pushBlock = (b: PMJson): void => {
      lists.flush()
      out.push(b)
    }

    const handle = async (el: Element): Promise<void> => {
      const n = el.localName
      if (n === 'p') {
        const pPr = kid(el, 'pPr')
        const styleId = attr(kid(pPr, 'pStyle'), 'val') ?? this.defaultParaStyle
        const style = this.styles.get(styleId)
        const isToc = /^(toc\d?|tocheading|toc ?\d|оглавление ?\d?|содержание ?\d?)$/i.test(styleId) || /^toc( heading| \d)/i.test(style?.name ?? '')
        if (isToc) {
          if (!tocEmitted) {
            pushBlock({ type: 'toc', attrs: { levels: 3 } })
            tocEmitted = true
          }
          return
        }
        tocEmitted = false
        const res = await this.paragraph(el)
        if (res.listInfo) lists.add(res.listInfo, res.nodes[0])
        else for (const b of res.nodes) pushBlock(b)
        if (res.sectionBreak) pushBlock({ type: 'pageBreak' })
      } else if (n === 'tbl') {
        tocEmitted = false
        pushBlock(await this.table(el))
      } else if (n === 'sdt') {
        const gallery = deep(kid(el, 'sdtPr') ?? el, 'docPartGallery')[0]
        const content = kid(el, 'sdtContent')
        if (gallery && /table of contents/i.test(attr(gallery, 'val') ?? '')) {
          if (!tocEmitted) pushBlock({ type: 'toc', attrs: { levels: 3 } })
          tocEmitted = true
        } else if (content) for (const c of Array.from(content.children)) await handle(c)
      } else if (n === 'ins' || n === 'customXml' || n === 'smartTag') {
        for (const c of Array.from(el.children)) await handle(c)
      } else if (n === 'del') {
        this.warn.add('revisions')
      }
    }

    for (const c of Array.from(parent.children)) await handle(c)
    lists.flush()
    return out
  }

  private effective(styleId: string | undefined): { r: RPr; p: PPr } {
    const r: RPr = { ...this.defaultRPr }
    const p: PPr = { ...this.defaultPPr }
    for (const s of this.chain(styleId)) {
      Object.assign(r, strip(s.r))
      Object.assign(p, strip(s.p))
    }
    return { r, p }
  }

  private async paragraph(el: Element): Promise<{ nodes: PMJson[]; listInfo?: ListInfo; sectionBreak?: boolean }> {
    const pPrEl = kid(el, 'pPr')
    const styleId = attr(kid(pPrEl, 'pStyle'), 'val') ?? this.defaultParaStyle
    const eff = this.effective(styleId)
    const direct = this.pPr(pPrEl)
    const p: PPr = { ...eff.p, ...strip(direct) }
    const styleName = this.styles.get(styleId)?.name ?? styleId

    let level = 0
    const hm = /^heading\s*([1-9])$/i.exec(styleName) ?? /^heading([1-9])$/i.exec(styleId)
    if (hm) level = parseInt(hm[1], 10)
    else if (p.outline !== undefined && p.outline < 6) level = p.outline + 1
    if (level > 6) level = 6

    const paraRPr = this.rPr(kid(pPrEl, 'rPr'))
    const base: RPr = { ...eff.r, ...strip(paraRPr) }
    const inline: PMJson[] = []
    const out: PMJson[] = []
    let hasBreakBefore = !!p.pageBreakBefore

    const flushParagraph = (): void => {
      const node = this.makeBlock(level, p, inline.splice(0), !!(p.numId && p.numId !== '0'))
      out.push(node)
    }

    const runs = async (container: Element, link: string | null, rpr: RPr): Promise<void> => {
      for (let c = container.firstElementChild; c; c = c.nextElementSibling) {
        const n = c.localName
        if (n === 'r') await this.run(c, rpr, link, inline, () => {
          flushParagraph()
          out.push({ type: 'pageBreak' })
        })
        else if (n === 'hyperlink') {
          const rid = c.getAttribute('r:id')
          const rel = rid ? this.rels.get(rid) : undefined
          const href = rel?.external ? rel.target : null
          await runs(c, href ?? link, rpr)
        } else if (n === 'ins' || n === 'smartTag' || n === 'customXml' || n === 'sdt' || n === 'sdtContent') await runs(c, link, rpr)
        else if (n === 'fldSimple') await runs(c, link, rpr)
        else if (n === 'del') this.warn.add('revisions')
      }
    }
    await runs(el, null, base)

    let sectionBreak = false
    const sp = kid(pPrEl, 'sectPr')
    if (sp) {
      const type = attr(kid(sp, 'type'), 'val')
      sectionBreak = type !== 'continuous'
    }

    flushParagraph()
    if (hasBreakBefore) {
      out.unshift({ type: 'pageBreak' })
      hasBreakBefore = false
    }

    let listInfo: ListInfo | undefined
    if (p.numId && p.numId !== '0' && out.length === 1 && out[0].type !== 'pageBreak') {
      listInfo = { numId: p.numId, ilvl: p.ilvl ?? 0 }
    }
    return { nodes: out, listInfo, sectionBreak }
  }

  private makeBlock(level: number, p: PPr, inline: PMJson[], inList: boolean): PMJson {
    const attrs: Record<string, unknown> = {}
    const align = p.jc === 'center' ? 'center' : p.jc === 'right' || p.jc === 'end' ? 'right' : p.jc === 'both' || p.jc === 'distribute' ? 'justify' : null
    if (align) attrs.textAlign = align
    if (p.line !== undefined && (p.lineRule ?? 'auto') === 'auto') {
      const m = Math.round((p.line / 240) * 100) / 100
      if (Math.abs(m - 1.15) > 0.01) attrs.lineHeight = m
    } else if (p.line === undefined) attrs.lineHeight = 1
    if (p.before !== undefined && p.before !== 0) attrs.spaceBefore = p.before
    const after = p.after ?? 0
    if (Math.abs(after - 8) > 0.01) attrs.spaceAfter = after
    if (!inList) {
      if (p.indL) attrs.indent = p.indL
      if (p.first) attrs.firstLine = p.first
      else if (p.hanging) attrs.firstLine = -p.hanging
    }
    const content = normalizeInline(inline)
    const node: PMJson = level
      ? { type: 'heading', attrs: { level, ...attrs } }
      : { type: 'paragraph', attrs }
    if (content.length) node.content = content
    return node
  }

  private async run(r: Element, base: RPr, link: string | null, inline: PMJson[], pageBreak: () => void): Promise<void> {
    const rStyle = attr(kid(kid(r, 'rPr'), 'rStyle'), 'val') ?? undefined
    const cs = this.chain(rStyle).filter((s) => s.type === 'character')
    const rpr: RPr = { ...base }
    for (const s of cs) Object.assign(rpr, strip(s.r))
    Object.assign(rpr, strip(this.rPr(kid(r, 'rPr'))))
    const marks = this.marks(rpr, link)

    const pushText = (text: string): void => {
      if (!text) return
      inline.push({ type: 'text', text: rpr.caps ? text.toUpperCase() : text, marks: marks.length ? marks : undefined })
    }

    for (let c = r.firstElementChild; c; c = c.nextElementSibling) {
      switch (c.localName) {
        case 't':
          pushText(c.textContent ?? '')
          break
        case 'tab':
          pushText('\t')
          break
        case 'noBreakHyphen':
          pushText('\u2011')
          break
        case 'br': {
          const type = attr(c, 'type')
          if (type === 'page') pageBreak()
          else inline.push({ type: 'hardBreak' })
          break
        }
        case 'footnoteReference': {
          const id = attr(c, 'id')
          inline.push({ type: 'footnote', attrs: { text: (id !== null ? this.footnotes.get(id) : '') ?? '' } })
          break
        }
        case 'drawing':
        case 'pict': {
          const img = await this.image(c)
          if (img) inline.push(img)
          break
        }
        case 'commentReference':
          this.warn.add('comments')
          break
        case 'object':
          this.warn.add('objects')
          break
      }
    }
  }

  private marks(r: RPr, link: string | null): NonNullable<PMJson['marks']> {
    const m: NonNullable<PMJson['marks']> = []
    if (r.b) m.push({ type: 'bold' })
    if (r.i) m.push({ type: 'italic' })
    if (r.u) m.push({ type: 'underline' })
    if (r.strike) m.push({ type: 'strike' })
    if (r.vert === 'sub') m.push({ type: 'subscript' })
    if (r.vert === 'sup') m.push({ type: 'superscript' })
    if (r.highlight) m.push({ type: 'highlight', attrs: { color: r.highlight } })
    const ts: Record<string, string> = {}
    if (r.color && r.color !== '#000000') ts.color = r.color
    if (r.font && r.font !== DEFAULT_FONT) ts.fontFamily = r.font
    if (r.sz && Math.abs(r.sz - DEFAULT_SIZE) > 0.01) ts.fontSize = `${r.sz}pt`
    if (Object.keys(ts).length) m.push({ type: 'textStyle', attrs: ts })
    if (link) m.push({ type: 'link', attrs: { href: link } })
    return m
  }

  private async media(target: string): Promise<{ url: string } | null> {
    const path = target.startsWith('/') ? target.slice(1) : `word/${target}`.replace(/word\/\.\.\//, '')
    const cached = this.mediaCache.get(path)
    if (cached) return { url: cached }
    const f = this.zip.file(path)
    if (!f) return null
    const ext = path.split('.').pop()?.toLowerCase() ?? ''
    const mime = IMAGE_MIME[ext]
    if (!mime) {
      this.warn.add('images')
      return null
    }
    const b64 = await f.async('base64')
    const url = `data:${mime};base64,${b64}`
    this.mediaCache.set(path, url)
    return { url }
  }

  private async image(el: Element): Promise<PMJson | null> {
    const blip = deep(el, 'blip')[0]
    const rid = blip?.getAttribute('r:embed') ?? deep(el, 'imagedata')[0]?.getAttribute('r:id')
    if (!rid) {
      this.warn.add('shapes')
      return null
    }
    const rel = this.rels.get(rid)
    if (!rel) return null
    const m = await this.media(rel.target)
    if (!m) return null
    const ext = deep(el, 'extent')[0]
    const attrs: Record<string, unknown> = { src: m.url }
    if (ext) {
      const cx = parseFloat(ext.getAttribute('cx') ?? '0') / 9525
      const cy = parseFloat(ext.getAttribute('cy') ?? '0') / 9525
      if (cx > 0 && cy > 0) {
        attrs.width = Math.round(cx)
        attrs.height = Math.round(cy)
      }
    }
    const descr = deep(el, 'docPr')[0]?.getAttribute('descr')
    if (descr) attrs.alt = descr
    return { type: 'image', attrs }
  }

  // ───────────── таблицы ─────────────

  private async table(tbl: Element): Promise<PMJson> {
    const grid = kids(kid(tbl, 'tblGrid'), 'gridCol').map((g) => parseFloat(attr(g, 'w') ?? '0') / 15)
    const tblPr = kid(tbl, 'tblPr')
    const styleId = attr(kid(tblPr, 'tblStyle'), 'val') ?? undefined
    const styleBorders = this.chain(styleId).some((s) => s.borders) || /grid/i.test(styleId ?? '')
    const own = kid(tblPr, 'tblBorders')
    const ownBorders = own ? kids(own, 'top').concat(kids(own, 'insideH'), kids(own, 'left')).some((b) => !['nil', 'none'].includes(attr(b, 'val') ?? 'none')) : null
    const bordered = ownBorders ?? styleBorders

    const rows: PMJson[] = []
    const open = new Map<number, PMJson>()
    for (const tr of kids(tbl, 'tr')) {
      const isHeader = on(kid(kid(tr, 'trPr'), 'tblHeader')) === true
      const cells: PMJson[] = []
      let col = 0
      for (const tc of kids(tr, 'tc')) {
        const pr = kid(tc, 'tcPr')
        const span = parseInt(attr(kid(pr, 'gridSpan'), 'val') ?? '1', 10) || 1
        const vm = kid(pr, 'vMerge')
        const vmVal = vm ? (attr(vm, 'val') ?? 'continue') : null
        if (vmVal === 'continue') {
          const opener = open.get(col)
          if (opener?.attrs) opener.attrs.rowspan = ((opener.attrs.rowspan as number) ?? 1) + 1
          col += span
          continue
        }
        const content = await this.blocks(tc)
        const colwidth = grid.length >= col + span && grid.slice(col, col + span).every((w) => w > 0) ? grid.slice(col, col + span).map((w) => Math.round(w)) : null
        const attrs: Record<string, unknown> = { colspan: span, rowspan: 1, colwidth }
        const fill = hexColor(attr(kid(pr, 'shd'), 'fill'))
        if (fill) attrs.background = fill
        if (!bordered) attrs.noBorder = true
        const cell: PMJson = { type: isHeader ? 'tableHeader' : 'tableCell', attrs, content: content.length ? sanitizeCell(content) : [{ type: 'paragraph' }] }
        cells.push(cell)
        for (let k = 0; k < span; k++) {
          if (vmVal === 'restart') open.set(col + k, cell)
          else open.delete(col + k)
        }
        col += span
      }
      if (cells.length) rows.push({ type: 'tableRow', content: cells })
    }
    if (!rows.length) return { type: 'paragraph' }
    return { type: 'table', content: rows }
  }
}

function sanitizeCell(blocks: PMJson[]): PMJson[] {
  return blocks.filter((b) => b.type !== 'toc' && b.type !== 'pageBreak').length ? blocks.filter((b) => b.type !== 'toc' && b.type !== 'pageBreak') : [{ type: 'paragraph' }]
}

function strip<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {}
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v
  return out
}

function sameMarks(a: PMJson['marks'], b: PMJson['marks']): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
}

function normalizeInline(nodes: PMJson[]): PMJson[] {
  const out: PMJson[] = []
  for (const n of nodes) {
    const last = out[out.length - 1]
    if (n.type === 'text' && last?.type === 'text' && sameMarks(last.marks, n.marks)) last.text = (last.text ?? '') + (n.text ?? '')
    else out.push({ ...n })
  }
  return out
}

// ───────────── списки ─────────────

interface ListInfo {
  numId: string
  ilvl: number
}

const TYPE_OF: Record<string, string> = {
  decimal: '1',
  lowerLetter: 'a',
  upperLetter: 'A',
  lowerRoman: 'i',
  upperRoman: 'I'
}

class ListBuilder {
  private stack: { level: number; numId: string; node: PMJson }[] = []

  constructor(
    private nums: Map<string, Map<number, NumLevel>>,
    private out: PMJson[]
  ) {}

  add(info: ListInfo, para: PMJson): void {
    const { numId, ilvl } = info
    while (this.stack.length && this.stack[this.stack.length - 1].level > ilvl) this.stack.pop()
    const top = this.stack[this.stack.length - 1]
    if (top && top.level === ilvl && top.numId !== numId) this.stack.pop()
    let cur = this.stack[this.stack.length - 1]
    if (!cur || cur.level < ilvl || cur.numId !== numId) {
      const lvl = this.nums.get(numId)?.get(ilvl)
      const bullet = !lvl || lvl.fmt === 'bullet' || lvl.fmt === 'none'
      const node: PMJson = bullet
        ? { type: 'bulletList', content: [] }
        : { type: 'orderedList', attrs: { start: lvl.start, type: TYPE_OF[lvl.fmt] ?? '1' }, content: [] }
      if (cur) {
        const parentItem = cur.node.content![cur.node.content!.length - 1]
        parentItem.content!.push(node)
      } else this.out.push(node)
      cur = { level: ilvl, numId, node }
      this.stack.push(cur)
    }
    cur.node.content!.push({ type: 'listItem', content: [para] })
  }

  flush(): void {
    this.stack = []
  }
}
