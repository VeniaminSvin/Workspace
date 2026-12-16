import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { extractWsAnnots, hasWsMarker, writeAnnots, type Annot } from '../src/renderer/modules/pdf/annots'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function blankPdf(pages = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage([595, 842])
  return doc.save()
}

const sample = (): Annot[] => [
  { id: 'h1', type: 'highlight', page: 0, color: '#ffe14d', rects: [[50, 700, 200, 720], [50, 680, 120, 700]], quote: 'Привет', text: 'заметка', created: 1 },
  { id: 'n1', type: 'note', page: 1, color: '#ffe14d', rect: [100, 500, 120, 520], text: 'Note text', created: 2 },
  { id: 'i1', type: 'ink', page: 0, color: '#d92d20', strokes: [[[10, 10], [60, 80], [120, 20]]], lineWidth: 3, created: 3 },
  { id: 's1', type: 'signature', page: 1, color: '#000000', rect: [300, 100, 420, 150], png: PNG, created: 4 }
]

describe('annotations round trip', () => {
  it('marks a PDF without annotations as clean', async () => {
    expect(hasWsMarker(await blankPdf())).toBe(false)
  })

  it('writes annotations and reads them back', async () => {
    const base = await blankPdf()
    const written = await writeAnnots(base, sample())
    expect(hasWsMarker(written)).toBe(true)

    const { annots, stripped } = await extractWsAnnots(written)
    expect(annots).toHaveLength(4)
    expect(hasWsMarker(stripped)).toBe(false)

    const byId = new Map(annots.map((a) => [a.id, a]))
    const h = byId.get('h1')!
    expect(h.type).toBe('highlight')
    expect(h.page).toBe(0)
    expect(h.rects).toHaveLength(2)
    expect(h.text).toBe('заметка')
    expect(h.quote).toBe('Привет')

    const n = byId.get('n1')!
    expect(n.page).toBe(1)
    expect(n.text).toBe('Note text')

    const ink = byId.get('i1')!
    expect(ink.strokes![0]).toHaveLength(3)
    expect(ink.lineWidth).toBeCloseTo(3)

    const s = byId.get('s1')!
    expect(s.png).toBe(`data:image/png;base64,${PNG}`)
    expect(s.rect![2] - s.rect![0]).toBeCloseTo(120)
  })

  it('does not duplicate annotations or grow the file over repeated saves', async () => {
    let bytes = await writeAnnots(await blankPdf(), sample())
    const firstSize = bytes.length
    for (let i = 0; i < 3; i++) {
      const { annots, stripped } = await extractWsAnnots(bytes)
      bytes = await writeAnnots(stripped, annots)
    }
    const { annots } = await extractWsAnnots(bytes)
    expect(annots).toHaveLength(4)
    expect(bytes.length).toBeLessThan(firstSize * 1.05)
  })
})
