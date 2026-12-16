import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  type PDFObject
} from 'pdf-lib'

export type Rect = [number, number, number, number]
export type Pt = [number, number]
export type AnnotType = 'highlight' | 'note' | 'ink' | 'signature'

// Все координаты — в пользовательском пространстве PDF-страницы (пункты, начало внизу слева)
export interface Annot {
  id: string
  type: AnnotType
  page: number
  color: string
  rects?: Rect[]
  rect?: Rect
  strokes?: Pt[][]
  lineWidth?: number
  text?: string
  quote?: string
  png?: string
  created: number
}

export const NOTE_SIZE = 20

const MARK = new TextEncoder().encode('/WsAnnot')

export function hasWsMarker(bytes: Uint8Array): boolean {
  const n = MARK.length
  const first = MARK[0]
  outer: for (let i = bytes.length - n; i >= 0; i--) {
    if (bytes[i] !== first) continue
    for (let j = 1; j < n; j++) if (bytes[i + j] !== MARK[j]) continue outer
    return true
  }
  return false
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  const v = m ? parseInt(m[1], 16) : 0xffeb3b
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (x: number): string => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

export function unionRects(rects: Rect[]): Rect {
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const r of rects) {
    x1 = Math.min(x1, r[0])
    y1 = Math.min(y1, r[1])
    x2 = Math.max(x2, r[2])
    y2 = Math.max(y2, r[3])
  }
  return [x1, y1, x2, y2]
}

export function annotBounds(a: Annot): Rect {
  if (a.type === 'highlight') return unionRects(a.rects ?? [[0, 0, 0, 0]])
  if (a.type === 'ink') {
    const pts = (a.strokes ?? []).flat()
    const w = (a.lineWidth ?? 2) / 2
    if (!pts.length) return [0, 0, 0, 0]
    const xs = pts.map((p) => p[0])
    const ys = pts.map((p) => p[1])
    return [Math.min(...xs) - w, Math.min(...ys) - w, Math.max(...xs) + w, Math.max(...ys) + w]
  }
  return a.rect ?? [0, 0, 0, 0]
}

const n3 = (x: number): number => Math.round(x * 1000) / 1000

function pdfDate(ms: number): PDFString {
  const d = new Date(ms)
  const p = (x: number, l = 2): string => String(x).padStart(l, '0')
  return PDFString.of(
    `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
  )
}

function dataUrlToBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(',') + 1)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function bytesToDataUrl(bytes: Uint8Array): string {
  let s = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return `data:image/png;base64,${btoa(s)}`
}

export async function writeAnnots(base: Uint8Array, annots: Annot[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(base, { ignoreEncryption: true, updateMetadata: false })
  const ctx = doc.context
  const pages = doc.getPages()

  const stream = (content: string | Uint8Array, dict: Record<string, unknown>): PDFRef =>
    ctx.register(ctx.stream(content, dict as never))

  for (const a of annots) {
    const page = pages[a.page]
    if (!page) continue
    const [r, g, b] = hexToRgb(a.color)
    const common: Record<string, unknown> = {
      Type: 'Annot',
      F: 4,
      NM: PDFString.of(`ws-${a.id}`),
      T: PDFString.of('Workspace'),
      M: pdfDate(a.created),
      WsAnnot: true,
      WsId: PDFString.of(a.id)
    }
    if (a.text) common.Contents = PDFHexString.fromText(a.text)
    if (a.quote) common.WsQuote = PDFHexString.fromText(a.quote)

    let dict: PDFDict | null = null

    if (a.type === 'highlight' && a.rects?.length) {
      const bb = unionRects(a.rects)
      const quad = a.rects.flatMap(([x1, y1, x2, y2]) => [x1, y2, x2, y2, x1, y1, x2, y1].map(n3))
      const content = `/GS gs ${n3(r)} ${n3(g)} ${n3(b)} rg ` + a.rects.map(([x1, y1, x2, y2]) => `${n3(x1)} ${n3(y1)} ${n3(x2 - x1)} ${n3(y2 - y1)} re f`).join(' ')
      const ap = stream(content, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: bb.map(n3),
        Resources: { ExtGState: { GS: { Type: 'ExtGState', BM: 'Multiply' } } }
      })
      dict = ctx.obj({ ...common, Subtype: 'Highlight', Rect: bb.map(n3), QuadPoints: quad, C: [r, g, b].map(n3), AP: { N: ap } })
    } else if (a.type === 'ink' && a.strokes?.length) {
      const bb = annotBounds(a)
      const w = a.lineWidth ?? 2
      const path = a.strokes
        .map((s) => s.map((p, i) => `${n3(p[0])} ${n3(p[1])} ${i === 0 ? 'm' : 'l'}`).join(' ') + ' S')
        .join(' ')
      const content = `q ${n3(r)} ${n3(g)} ${n3(b)} RG ${n3(w)} w 1 J 1 j ${path} Q`
      const ap = stream(content, { Type: 'XObject', Subtype: 'Form', BBox: bb.map(n3) })
      dict = ctx.obj({
        ...common,
        Subtype: 'Ink',
        Rect: bb.map(n3),
        InkList: a.strokes.map((s) => s.flatMap((p) => [n3(p[0]), n3(p[1])])),
        C: [r, g, b].map(n3),
        BS: { W: n3(w) },
        AP: { N: ap }
      })
    } else if (a.type === 'note' && a.rect) {
      const [x, y] = [a.rect[0], a.rect[1]]
      const s = NOTE_SIZE
      const rect: Rect = [x, y, x + s, y + s]
      const content = `q ${n3(r)} ${n3(g)} ${n3(b)} rg 0.35 0.28 0 RG 1 w 1 1 18 18 re B 0.35 0.28 0 RG 4 14 m 16 14 l S 4 10 m 16 10 l S 4 6 m 11 6 l S Q`
      const ap = stream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, s, s] })
      dict = ctx.obj({ ...common, F: 28, Subtype: 'Text', Name: 'Comment', Rect: rect.map(n3), C: [r, g, b].map(n3), AP: { N: ap } })
    } else if (a.type === 'signature' && a.rect && a.png) {
      const png = dataUrlToBytes(a.png)
      const img = await doc.embedPng(png)
      const [x1, y1, x2, y2] = a.rect
      const w = x2 - x1
      const h = y2 - y1
      const ap = stream(`q ${n3(w)} 0 0 ${n3(h)} 0 0 cm /Im0 Do Q`, {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, n3(w), n3(h)],
        Resources: { XObject: { Im0: img.ref } }
      })
      const pngRef = stream(png, {})
      dict = ctx.obj({ ...common, Subtype: 'Stamp', Name: 'Workspace', Rect: a.rect.map(n3), AP: { N: ap }, WsSig: pngRef })
    }
    if (dict) page.node.addAnnot(ctx.register(dict))
  }
  return doc.save({ useObjectStreams: false })
}

function numArray(o: PDFObject | undefined): number[] | null {
  if (!(o instanceof PDFArray)) return null
  const out: number[] = []
  for (let i = 0; i < o.size(); i++) {
    const v = o.lookup(i)
    if (!(v instanceof PDFNumber)) return null
    out.push(v.asNumber())
  }
  return out
}

function textOf(o: PDFObject | undefined): string | undefined {
  if (o instanceof PDFString || o instanceof PDFHexString) return o.decodeText()
  return undefined
}

// pdf-lib не удаляет «осиротевшие» объекты сам — без этого файл растёт при каждом сохранении
function collectGarbage(doc: PDFDocument): void {
  const ctx = doc.context
  const seen = new Set<PDFRef>()
  const stack: PDFObject[] = Object.values(ctx.trailerInfo).filter(Boolean) as PDFObject[]
  while (stack.length) {
    const o = stack.pop()!
    if (o instanceof PDFRef) {
      if (seen.has(o)) continue
      seen.add(o)
      const target = ctx.lookup(o)
      if (target) stack.push(target)
    } else if (o instanceof PDFDict) {
      o.values().forEach((v) => stack.push(v))
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) stack.push(o.get(i))
    } else if (o instanceof PDFRawStream) {
      o.dict.values().forEach((v) => stack.push(v))
    }
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref)) ctx.delete(ref)
}

export async function extractWsAnnots(bytes: Uint8Array): Promise<{ annots: Annot[]; stripped: Uint8Array }> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
  const ctx = doc.context
  const annots: Annot[] = []
  const WS = PDFName.of('WsAnnot')
  doc.getPages().forEach((page, pi) => {
    const arr = page.node.Annots()
    if (!arr) return
    const keep: PDFObject[] = []
    for (let i = 0; i < arr.size(); i++) {
      const raw = arr.get(i)
      const d = ctx.lookupMaybe(raw, PDFDict)
      if (!d || !d.has(WS)) {
        keep.push(raw)
        continue
      }
      const sub = d.get(PDFName.of('Subtype'))
      const subName = sub instanceof PDFName ? sub.decodeText() : ''
      const id = textOf(d.get(PDFName.of('WsId'))) ?? `ws${pi}-${i}`
      const c = numArray(d.lookup(PDFName.of('C')))
      const color = c && c.length >= 3 ? rgbToHex(c[0], c[1], c[2]) : '#ffeb3b'
      const base = {
        id,
        page: pi,
        color,
        text: textOf(d.get(PDFName.of('Contents'))),
        quote: textOf(d.get(PDFName.of('WsQuote'))),
        created: Date.now()
      }
      if (subName === 'Highlight') {
        const q = numArray(d.lookup(PDFName.of('QuadPoints'))) ?? []
        const rects: Rect[] = []
        for (let k = 0; k + 7 < q.length; k += 8) {
          const xs = [q[k], q[k + 2], q[k + 4], q[k + 6]]
          const ys = [q[k + 1], q[k + 3], q[k + 5], q[k + 7]]
          rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
        }
        if (rects.length) annots.push({ ...base, type: 'highlight', rects })
      } else if (subName === 'Ink') {
        const list = d.lookup(PDFName.of('InkList'))
        const strokes: Pt[][] = []
        if (list instanceof PDFArray) {
          for (let k = 0; k < list.size(); k++) {
            const flat = numArray(list.lookup(k)) ?? []
            const s: Pt[] = []
            for (let j = 0; j + 1 < flat.length; j += 2) s.push([flat[j], flat[j + 1]])
            if (s.length) strokes.push(s)
          }
        }
        const bs = d.lookup(PDFName.of('BS'))
        const w = bs instanceof PDFDict ? bs.lookup(PDFName.of('W')) : undefined
        if (strokes.length) annots.push({ ...base, type: 'ink', strokes, lineWidth: w instanceof PDFNumber ? w.asNumber() : 2 })
      } else if (subName === 'Text') {
        const r = numArray(d.lookup(PDFName.of('Rect')))
        if (r && r.length === 4) annots.push({ ...base, type: 'note', rect: [r[0], r[1], r[0] + NOTE_SIZE, r[1] + NOTE_SIZE] })
      } else if (subName === 'Stamp') {
        const r = numArray(d.lookup(PDFName.of('Rect')))
        const sig = d.lookup(PDFName.of('WsSig'))
        if (r && r.length === 4 && sig instanceof PDFRawStream) {
          annots.push({ ...base, type: 'signature', rect: [r[0], r[1], r[2], r[3]], png: bytesToDataUrl(sig.getContents()) })
        }
      }
    }
    page.node.set(PDFName.of('Annots'), ctx.obj(keep))
  })
  collectGarbage(doc)
  const stripped = await doc.save({ useObjectStreams: false })
  return { annots, stripped }
}
