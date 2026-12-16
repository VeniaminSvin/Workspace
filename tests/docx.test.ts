// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { exportDocx } from '../src/renderer/modules/word/docx-export'
import { DocxReader, type PMJson } from '../src/renderer/modules/word/docx-import'
import { defaultPageSetup } from '../src/renderer/modules/word/model'

const text = (t: string, marks?: PMJson['marks']): PMJson => ({ type: 'text', text: t, marks })

const sample: PMJson = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1, textAlign: 'center' }, content: [text('Заголовок')] },
    {
      type: 'paragraph',
      attrs: { textAlign: 'justify', lineHeight: 1.5, spaceAfter: 12, indent: 18 },
      content: [
        text('Обычный '),
        text('жирный', [{ type: 'bold' }]),
        text(' и '),
        text('цветной', [{ type: 'italic' }, { type: 'textStyle', attrs: { color: '#d92d20', fontFamily: 'Arial', fontSize: '14pt' } }]),
        text(' сайт', [{ type: 'link', attrs: { href: 'https://example.com/' } }]),
        { type: 'footnote', attrs: { text: 'Текст сноски' } }
      ]
    },
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [text('Пункт 1')] }, { type: 'orderedList', attrs: { start: 1, type: '1' }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('Вложенный')] }] }] }] },
        { type: 'listItem', content: [{ type: 'paragraph', content: [text('Пункт 2')] }] }
      ]
    },
    { type: 'pageBreak' },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', attrs: { colspan: 1, rowspan: 1, colwidth: [150], background: '#ffeeaa' }, content: [{ type: 'paragraph', content: [text('A')] }] },
            { type: 'tableHeader', attrs: { colspan: 1, rowspan: 1, colwidth: [200] }, content: [{ type: 'paragraph', content: [text('B')] }] }
          ]
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', attrs: { colspan: 2, rowspan: 1, colwidth: [150, 200] }, content: [{ type: 'paragraph', content: [text('Объединённая')] }] }
          ]
        }
      ]
    },
    { type: 'toc', attrs: { levels: 3 } }
  ]
}

function plain(n: PMJson): string {
  if (n.type === 'text') return n.text ?? ''
  return (n.content ?? []).map(plain).join('')
}

function find(n: PMJson, type: string, out: PMJson[] = []): PMJson[] {
  if (n.type === type) out.push(n)
  n.content?.forEach((c) => find(c, type, out))
  return out
}

describe('docx round trip', () => {
  it('keeps text, formatting, lists, tables and page setup', async () => {
    const setup = defaultPageSetup()
    setup.landscape = true
    setup.margins = { top: 15, right: 18, bottom: 22, left: 30 }
    setup.footer = { left: '', center: 'Стр. {page} из {pages}', right: '' }
    const bytes = await exportDocx(sample, { setup, headingPages: [1], tocTitle: 'Содержание' })
    expect(bytes.length).toBeGreaterThan(2000)

    const res = await new DocxReader().read(bytes)
    const doc = res.doc

    const heading = find(doc, 'heading')[0]
    expect(heading.attrs?.level).toBe(1)
    expect(heading.attrs?.textAlign).toBe('center')
    expect(plain(heading)).toBe('Заголовок')

    const para = find(doc, 'paragraph').find((p) => plain(p).startsWith('Обычный'))!
    expect(para.attrs?.textAlign).toBe('justify')
    expect(para.attrs?.lineHeight).toBe(1.5)
    expect(para.attrs?.spaceAfter).toBe(12)
    const bold = para.content!.find((c) => c.text === 'жирный')!
    expect(bold.marks?.some((m) => m.type === 'bold')).toBe(true)
    const colored = para.content!.find((c) => c.text === 'цветной')!
    const ts = colored.marks!.find((m) => m.type === 'textStyle')!
    expect(ts.attrs).toMatchObject({ color: '#d92d20', fontFamily: 'Arial', fontSize: '14pt' })
    const linked = para.content!.find((c) => c.marks?.some((m) => m.type === 'link'))!
    expect(linked.marks!.find((m) => m.type === 'link')!.attrs?.href).toBe('https://example.com/')
    expect(find(para, 'footnote')[0].attrs?.text).toBe('Текст сноски')

    expect(find(doc, 'bulletList')).toHaveLength(1)
    expect(find(doc, 'orderedList')).toHaveLength(1)
    expect(find(doc, 'listItem')).toHaveLength(3)

    expect(find(doc, 'pageBreak').length).toBeGreaterThanOrEqual(1)

    const tbl = find(doc, 'table')[0]
    expect(find(tbl, 'tableRow')).toHaveLength(2)
    const merged = find(tbl, 'tableCell')[0]
    expect(merged.attrs?.colspan).toBe(2)
    expect(find(tbl, 'tableHeader')[0].attrs?.background).toBe('#ffeeaa')

    expect(find(doc, 'toc')).toHaveLength(1)

    expect(res.setup.landscape).toBe(true)
    expect(res.setup.size).toBe('A4')
    expect(res.setup.margins.left).toBeCloseTo(30, 0)
    expect(res.setup.footer.center).toBe('Стр. {page} из {pages}')
  })
})
