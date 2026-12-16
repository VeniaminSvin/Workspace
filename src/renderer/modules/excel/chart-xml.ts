import JSZip from 'jszip'
import { chartLayout, chartSource } from './chart-data'
import type { ChartDef, SheetMeta, Workbook } from './engine'
import { colIndex, colName, type Rect } from './model'

const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const EMU = 9525

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unesc = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const abs = (r: number, c: number): string => `$${colName(c)}$${r + 1}`
const quote = (name: string): string => `'${name.replace(/'/g, "''")}'`

// ───────────── запись ─────────────

const AX_CAT = 111111
const AX_VAL = 222222

function chartXml(wb: Workbook, owner: SheetMeta, def: ChartDef): string {
  const m = chartSource(wb, owner, def)
  const lay = chartLayout(wb, m, def)
  const g = def.range
  const ref = (r1: number, c1: number, r2: number, c2: number): string => `${quote(m.name)}!${abs(r1, c1)}${r1 === r2 && c1 === c2 ? '' : `:${abs(r2, c2)}`}`
  const f = (r1: number, c1: number, r2: number, c2: number): string => `<c:f>${esc(ref(r1, c1, r2, c2))}</c:f>`
  const scatter = def.type === 'scatter'
  const sers: string[] = []
  for (let c = lay.cStart, i = 0; c <= g.c2; c++, i++) {
    const tx = lay.header ? `<c:tx><c:strRef>${f(g.r1, c, g.r1, c)}</c:strRef></c:tx>` : ''
    let cat = ''
    if (lay.catCol !== null) {
      const col = f(lay.rStart, lay.catCol, g.r2, lay.catCol)
      if (scatter) cat = `<c:xVal><c:numRef>${col}</c:numRef></c:xVal>`
      else cat = lay.textCats ? `<c:cat><c:strRef>${col}</c:strRef></c:cat>` : `<c:cat><c:numRef>${col}</c:numRef></c:cat>`
    }
    const vals = f(lay.rStart, c, g.r2, c)
    const head = `<c:idx val="${i}"/><c:order val="${i}"/>${tx}`
    if (scatter) sers.push(`<c:ser>${head}<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="7"/></c:marker>${cat}<c:yVal><c:numRef>${vals}</c:numRef></c:yVal><c:smooth val="0"/></c:ser>`)
    else if (def.type === 'line') sers.push(`<c:ser>${head}<c:marker><c:symbol val="none"/></c:marker>${cat}<c:val><c:numRef>${vals}</c:numRef></c:val><c:smooth val="0"/></c:ser>`)
    else if (def.type === 'col' || def.type === 'bar') sers.push(`<c:ser>${head}<c:invertIfNegative val="0"/>${cat}<c:val><c:numRef>${vals}</c:numRef></c:val></c:ser>`)
    else sers.push(`<c:ser>${head}${cat}<c:val><c:numRef>${vals}</c:numRef></c:val></c:ser>`)
  }
  const pieLike = def.type === 'pie' || def.type === 'doughnut'
  const ids = `<c:axId val="${AX_CAT}"/><c:axId val="${AX_VAL}"/>`
  let plot: string
  switch (def.type) {
    case 'col':
    case 'bar':
      plot = `<c:barChart><c:barDir val="${def.type}"/><c:grouping val="${def.stacked ? 'stacked' : 'clustered'}"/><c:varyColors val="0"/>${sers.join('')}<c:gapWidth val="150"/>${def.stacked ? '<c:overlap val="100"/>' : ''}${ids}</c:barChart>`
      break
    case 'line':
      plot = `<c:lineChart><c:grouping val="${def.stacked ? 'stacked' : 'standard'}"/><c:varyColors val="0"/>${sers.join('')}<c:marker val="1"/>${ids}</c:lineChart>`
      break
    case 'area':
      plot = `<c:areaChart><c:grouping val="${def.stacked ? 'stacked' : 'standard'}"/><c:varyColors val="0"/>${sers.join('')}${ids}</c:areaChart>`
      break
    case 'pie':
      plot = `<c:pieChart><c:varyColors val="1"/>${sers.slice(0, 1).join('')}<c:firstSliceAng val="0"/></c:pieChart>`
      break
    case 'doughnut':
      plot = `<c:doughnutChart><c:varyColors val="1"/>${sers.slice(0, 1).join('')}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>`
      break
    default:
      plot = `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${sers.join('')}${ids}</c:scatterChart>`
  }
  const axis = (id: number, cross: number, kind: 'cat' | 'val', pos: string): string => {
    const common = `<c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${pos}"/>`
    const tail = `<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="${cross}"/><c:crosses val="autoZero"/>`
    if (kind === 'cat') return `<c:catAx>${common}${tail}<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`
    return `<c:valAx>${common}<c:majorGridlines/>${tail}<c:crossBetween val="${scatter ? 'midCat' : 'between'}"/></c:valAx>`
  }
  let axes = ''
  if (scatter) axes = axis(AX_CAT, AX_VAL, 'val', 'b') + axis(AX_VAL, AX_CAT, 'val', 'l')
  else if (!pieLike) axes = def.type === 'bar' ? axis(AX_CAT, AX_VAL, 'cat', 'l') + axis(AX_VAL, AX_CAT, 'val', 'b') : axis(AX_CAT, AX_VAL, 'cat', 'b') + axis(AX_VAL, AX_CAT, 'val', 'l')
  const title = def.title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1400" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="1400" b="1"/><a:t>${esc(def.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`
    : ''
  const legend = def.legend ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${NS_REL}"><c:roundedCorners val="0"/><c:chart>${title}<c:autoTitleDeleted val="${def.title ? 0 : 1}"/><c:plotArea><c:layout/>${plot}${axes}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`
}

function anchorXml(owner: SheetMeta, def: ChartDef, n: number, rid: string): string {
  const cell = (axis: typeof owner.cols, p: number): { i: number; off: number } => {
    const i = axis.at(Math.max(0, p))
    return { i, off: Math.max(0, Math.round((p - axis.pos(i)) * EMU)) }
  }
  const from = cell(owner.cols, def.x)
  const row = cell(owner.rows, def.y)
  return `<xdr:oneCellAnchor><xdr:from><xdr:col>${from.i}</xdr:col><xdr:colOff>${from.off}</xdr:colOff><xdr:row>${row.i}</xdr:row><xdr:rowOff>${row.off}</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(def.w * EMU)}" cy="${Math.round(def.h * EMU)}"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${n + 1}" name="Chart ${n}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`
}

/** Путь части относительно базового файла */
function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = base.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

const relsPath = (part: string): string => {
  const i = part.lastIndexOf('/')
  return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`
}

interface Rel {
  id: string
  type: string
  target: string
}

function parseRels(xml: string): Rel[] {
  const out: Rel[] = []
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0]
    const id = /\bId="([^"]*)"/.exec(tag)?.[1]
    const type = /\bType="([^"]*)"/.exec(tag)?.[1]
    const target = /\bTarget="([^"]*)"/.exec(tag)?.[1]
    if (id && type && target) out.push({ id, type, target: unesc(target) })
  }
  return out
}

/** Сопоставление имени листа с путём его части в архиве */
async function sheetParts(zip: JSZip): Promise<Map<string, string>> {
  const wbXml = (await zip.file('xl/workbook.xml')?.async('string')) ?? ''
  const rels = parseRels((await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '')
  const out = new Map<string, string>()
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(m[0])?.[1]
    const rid = /\br:id="([^"]*)"/.exec(m[0])?.[1]
    const rel = rels.find((r) => r.id === rid)
    if (name && rel) out.set(unesc(name), resolvePath('xl/workbook.xml', rel.target))
  }
  return out
}

/** Добавляет диаграммы листов в готовый xlsx (ExcelJS их не пишет) */
export async function addCharts(bytes: Uint8Array, wb: Workbook): Promise<Uint8Array> {
  if (!wb.sheets.some((s) => s.charts.length)) return bytes
  const zip = await JSZip.loadAsync(bytes)
  const parts = await sheetParts(zip)
  let types = (await zip.file('[Content_Types].xml')?.async('string')) ?? ''
  let chartNo = 0
  let drawNo = 0
  const overrides: string[] = []
  for (const meta of wb.sheets) {
    if (!meta.charts.length) continue
    const part = parts.get(meta.name)
    if (!part) continue
    drawNo++
    const drawPart = `xl/drawings/drawing${drawNo}.xml`
    const anchors: string[] = []
    const drawRels: string[] = []
    meta.charts.forEach((def, i) => {
      chartNo++
      const rid = `rId${i + 1}`
      zip.file(`xl/charts/chart${chartNo}.xml`, chartXml(wb, meta, def))
      drawRels.push(`<Relationship Id="${rid}" Type="${NS_REL}/chart" Target="../charts/chart${chartNo}.xml"/>`)
      anchors.push(anchorXml(meta, def, i + 1, rid))
      overrides.push(`<Override PartName="/xl/charts/chart${chartNo}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`)
    })
    zip.file(drawPart, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${NS_REL}">${anchors.join('')}</xdr:wsDr>`)
    zip.file(relsPath(drawPart), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${drawRels.join('')}</Relationships>`)
    overrides.push(`<Override PartName="/${drawPart}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`)

    const relFile = relsPath(part)
    const relXml = (await zip.file(relFile)?.async('string')) ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
    const rel = `<Relationship Id="rIdWsChart${drawNo}" Type="${NS_REL}/drawing" Target="../drawings/drawing${drawNo}.xml"/>`
    zip.file(relFile, relXml.replace('</Relationships>', `${rel}</Relationships>`))

    let sheet = (await zip.file(part)?.async('string')) ?? ''
    if (!/<worksheet\b[^>]*\bxmlns:r=/.test(sheet)) sheet = sheet.replace(/<worksheet\b/, `<worksheet xmlns:r="${NS_REL}"`)
    const tag = `<drawing r:id="rIdWsChart${drawNo}"/>`
    const before = /<(legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/.exec(sheet)
    sheet = before ? sheet.slice(0, before.index) + tag + sheet.slice(before.index) : sheet.replace('</worksheet>', `${tag}</worksheet>`)
    zip.file(part, sheet)
  }
  types = types.replace('</Types>', `${overrides.join('')}</Types>`)
  zip.file('[Content_Types].xml', types)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

// ───────────── чтение ─────────────

export interface ParsedChart {
  type: ChartDef['type']
  title: string
  legend: boolean
  stacked: boolean
  refs: string[]
}

const TYPES: [RegExp, ChartDef['type']][] = [
  [/<(?:\w+:)?bar(?:3D)?Chart\b/, 'col'],
  [/<(?:\w+:)?line(?:3D)?Chart\b/, 'line'],
  [/<(?:\w+:)?area(?:3D)?Chart\b/, 'area'],
  [/<(?:\w+:)?doughnutChart\b/, 'doughnut'],
  [/<(?:\w+:)?pie(?:3D)?Chart\b/, 'pie'],
  [/<(?:\w+:)?scatterChart\b/, 'scatter']
]

export function parseChartXml(xml: string): ParsedChart | null {
  let type: ChartDef['type'] | null = null
  let at = Infinity
  for (const [re, t] of TYPES) {
    const m = re.exec(xml)
    if (m && m.index < at) {
      at = m.index
      type = t
    }
  }
  if (!type) return null
  if (type === 'col' && /<(?:\w+:)?barDir\b[^>]*\bval="bar"/.test(xml)) type = 'bar'
  const plotAt = xml.search(/<(?:\w+:)?plotArea\b/)
  const head = plotAt > 0 ? xml.slice(0, plotAt) : ''
  const titleXml = /<(?:\w+:)?title\b[\s\S]*?<\/(?:\w+:)?title>/.exec(head)?.[0] ?? ''
  const title = [...titleXml.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => unesc(m[1])).join('')
  const refs = [...xml.matchAll(/<(?:\w+:)?f\b[^>]*>([\s\S]*?)<\/(?:\w+:)?f>/g)].map((m) => unesc(m[1]).trim())
  return {
    type,
    title,
    legend: /<(?:\w+:)?legend\b/.test(xml),
    stacked: /<(?:\w+:)?grouping\b[^>]*\bval="(?:stacked|percentStacked)"/.test(xml),
    refs
  }
}

/** Прямоугольник, охватывающий все ссылки на один лист */
export function refsToRange(refs: string[]): { sheet: string; range: Rect } | null {
  const re = /^(?:'((?:[^']|'')+)'|([^'!]+))!\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/
  let sheet: string | null = null
  let box: Rect | null = null
  for (const ref of refs) {
    const m = re.exec(ref)
    if (!m) continue
    const name = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2]
    if (sheet === null) sheet = name
    if (name !== sheet) continue
    const r1 = +m[4] - 1
    const c1 = colIndex(m[3])
    const r2 = (m[6] ? +m[6] : +m[4]) - 1
    const c2 = m[5] ? colIndex(m[5]) : c1
    box = box ? { r1: Math.min(box.r1, r1), c1: Math.min(box.c1, c1), r2: Math.max(box.r2, r2), c2: Math.max(box.c2, c2) } : { r1, c1, r2, c2 }
  }
  return sheet !== null && box ? { sheet, range: box } : null
}

interface Placement {
  rid: string
  x: number
  y: number
  w: number
  h: number
}

function placements(xml: string, meta: SheetMeta): Placement[] {
  const out: Placement[] = []
  const num = (s: string | undefined): number => (s === undefined ? 0 : Number(s))
  const px = (v: number): number => v / EMU
  const pt = (s: string, tag: string): { col: number; colOff: number; row: number; rowOff: number } | null => {
    const m = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${tag}>`).exec(s)
    if (!m) return null
    const get = (n: string): number => num(new RegExp(`<(?:\\w+:)?${n}>(-?\\d+)</`).exec(m[1])?.[1])
    return { col: get('col'), colOff: get('colOff'), row: get('row'), rowOff: get('rowOff') }
  }
  for (const m of xml.matchAll(/<(?:\w+:)?(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/(?:\w+:)?\1>/g)) {
    const body = m[0]
    const rid = /<(?:\w+:)?chart\b[^>]*\br:id="([^"]+)"/.exec(body)?.[1]
    if (!rid) continue
    let x = 0
    let y = 0
    let w = 440
    let h = 280
    if (m[1] === 'absoluteAnchor') {
      const p = /<(?:\w+:)?pos\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/.exec(body)
      const e = /<(?:\w+:)?ext\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(body)
      x = px(num(p?.[1]))
      y = px(num(p?.[2]))
      if (e) {
        w = px(+e[1])
        h = px(+e[2])
      }
    } else {
      const from = pt(body, 'from')
      if (!from) continue
      x = meta.cols.pos(from.col) + px(from.colOff)
      y = meta.rows.pos(from.row) + px(from.rowOff)
      if (m[1] === 'oneCellAnchor') {
        const e = /<(?:\w+:)?ext\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(body)
        if (e) {
          w = px(+e[1])
          h = px(+e[2])
        }
      } else {
        const to = pt(body, 'to')
        if (to) {
          w = meta.cols.pos(to.col) + px(to.colOff) - x
          h = meta.rows.pos(to.row) + px(to.rowOff) - y
        }
      }
    }
    out.push({ rid, x: Math.round(x), y: Math.round(y), w: Math.max(160, Math.round(w)), h: Math.max(110, Math.round(h)) })
  }
  return out
}

/** Читает диаграммы из xlsx; возвращает число пропущенных (неподдерживаемых) */
export async function readCharts(bytes: Uint8Array, sheets: Map<string, SheetMeta>, uid: () => string): Promise<number> {
  const zip = await JSZip.loadAsync(bytes)
  const parts = await sheetParts(zip)
  let skipped = 0
  for (const [name, part] of parts) {
    const meta = sheets.get(name)
    if (!meta) continue
    const rels = parseRels((await zip.file(relsPath(part))?.async('string')) ?? '')
    for (const drel of rels.filter((r) => r.type.endsWith('/drawing'))) {
      const drawPart = resolvePath(part, drel.target)
      const drawXml = await zip.file(drawPart)?.async('string')
      if (!drawXml) continue
      const dRels = parseRels((await zip.file(relsPath(drawPart))?.async('string')) ?? '')
      for (const p of placements(drawXml, meta)) {
        const rel = dRels.find((r) => r.id === p.rid)
        const chartXmlText = rel ? await zip.file(resolvePath(drawPart, rel.target))?.async('string') : undefined
        const parsed = chartXmlText ? parseChartXml(chartXmlText) : null
        const src = parsed ? refsToRange(parsed.refs) : null
        if (!parsed || !src) {
          skipped++
          continue
        }
        const def: ChartDef = { id: uid(), type: parsed.type, title: parsed.title, range: src.range, x: p.x, y: p.y, w: p.w, h: p.h, legend: parsed.legend, stacked: parsed.stacked || undefined }
        if (src.sheet !== meta.name) {
          if (!sheets.has(src.sheet)) {
            skipped++
            continue
          }
          def.src = src.sheet
        }
        meta.charts.push(def)
      }
    }
  }
  return skipped
}
