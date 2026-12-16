import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { SaxesParser } from 'saxes'
import { utils, write } from 'xlsx'
import { Workbook } from '../src/renderer/modules/excel/engine'
import { exportCsv, exportXlsx, importCsv, importXls, importXlsx } from '../src/renderer/modules/excel/xlsx'
import { parseInput, shiftFormula, normalizeFormula } from '../src/renderer/modules/excel/model'

const text = (wb: Workbook, r: number, c: number): string => wb.display(wb.sheets[0], r, c).t

describe('input parsing', () => {
  it('detects numbers, percents, dates and text', () => {
    expect(parseInput('12,5', 'ru-RU').value).toBe(12.5)
    expect(parseInput('1 234,5', 'ru-RU').value).toBe(1234.5)
    expect(parseInput('1,234.5', 'en-US').value).toBe(1234.5)
    expect(parseInput('15%', 'ru-RU')).toEqual({ value: 0.15, fmt: '0%' })
    expect(parseInput('01.02.2024', 'ru-RU').fmt).toBe('dd.mm.yyyy')
    expect(parseInput('abc', 'ru-RU').value).toBe('abc')
    expect(parseInput("'123", 'ru-RU').value).toBe('123')
  })

  it('shifts relative references only', () => {
    expect(shiftFormula('=A1+$B$2+C$3+$D4', 1, 1)).toBe('=B2+$B$2+D$3+$D5')
    expect(shiftFormula("='Tab1'!A1+Лист1!B2", 1, 0)).toBe("='Tab1'!A2+Лист1!B3")
    expect(shiftFormula('=SUM(A1:A3)&"A1"', 2, 0)).toBe('=SUM(A3:A5)&"A1"')
    expect(normalizeFormula('=A1;B1')).toBe('=A1,B1')
    expect(normalizeFormula('=Лист1!A1+Data!B2')).toBe("='Лист1'!A1+Data!B2")
  })
})

describe('workbook engine', () => {
  it('evaluates formulas and formats values', () => {
    const wb = new Workbook('ru-RU')
    const s = wb.sheets[0]
    wb.setInput(s, 0, 0, '10')
    wb.setInput(s, 1, 0, '2,5')
    wb.setInput(s, 2, 0, '=SUM(A1:A2)*2')
    wb.setInput(s, 3, 0, '=СУММ(A1;A2)')
    expect(wb.value(s, 2, 0)).toBe(25)
    expect(wb.value(s, 3, 0)).toBe(12.5)
    expect(text(wb, 1, 0)).toBe('2,5')
  })

  it('undoes and redoes cell edits and style changes', () => {
    const wb = new Workbook('ru-RU')
    const s = wb.sheets[0]
    wb.setInput(s, 0, 0, '5')
    wb.applyStyle(s, [{ r1: 0, c1: 0, r2: 0, c2: 0 }], { b: 1 })
    expect(wb.styleAt(s, 0, 0).b).toBe(1)
    wb.undo()
    expect(wb.styleAt(s, 0, 0).b).toBeUndefined()
    wb.undo()
    expect(wb.raw(s, 0, 0)).toBeNull()
    wb.redo()
    expect(wb.raw(s, 0, 0)).toBe(5)
  })

  it('inserts rows, keeping formulas and styles in step, and can undo', () => {
    const wb = new Workbook('ru-RU')
    const s = wb.sheets[0]
    wb.setInput(s, 0, 0, '1')
    wb.setInput(s, 1, 0, '2')
    wb.setInput(s, 2, 0, '=A1+A2')
    wb.applyStyle(s, [{ r1: 1, c1: 0, r2: 1, c2: 0 }], { bg: '#ffff00' })
    wb.insert(s, 'row', 1, 2)
    expect(wb.raw(s, 4, 0)).toBe('=A1+A4')
    expect(wb.styleAt(s, 3, 0).bg).toBe('#ffff00')
    wb.undo()
    expect(wb.raw(s, 2, 0)).toBe('=A1+A2')
    expect(wb.styleAt(s, 1, 0).bg).toBe('#ffff00')
  })

  it('sorts rows with formulas and a header', () => {
    const wb = new Workbook('ru-RU')
    const s = wb.sheets[0]
    wb.setInput(s, 0, 0, 'Имя')
    wb.setInput(s, 0, 1, 'Балл')
    const data: [string, string][] = [['В', '30'], ['А', '10'], ['Б', '20']]
    data.forEach(([n, v], i) => {
      wb.setInput(s, i + 1, 0, n)
      wb.setInput(s, i + 1, 1, v)
      wb.setInput(s, i + 1, 2, `=B${i + 2}*2`)
    })
    wb.sort(s, { r1: 0, c1: 0, r2: 3, c2: 2 }, 1, true, true)
    expect([1, 2, 3].map((r) => wb.value(s, r, 0))).toEqual(['А', 'Б', 'В'])
    expect([1, 2, 3].map((r) => wb.value(s, r, 2))).toEqual([20, 40, 60])
    expect(text(wb, 0, 0)).toBe('Имя')
  })

  it('fills series and copies formulas', () => {
    const wb = new Workbook('ru-RU')
    const s = wb.sheets[0]
    wb.setInput(s, 0, 0, '1')
    wb.setInput(s, 1, 0, '2')
    wb.fill(s, { r1: 0, c1: 0, r2: 1, c2: 0 }, { r1: 2, c1: 0, r2: 4, c2: 0 })
    expect([2, 3, 4].map((r) => wb.value(s, r, 0))).toEqual([3, 4, 5])
    wb.setInput(s, 0, 1, '=A1*10')
    wb.fill(s, { r1: 0, c1: 1, r2: 0, c2: 1 }, { r1: 1, c1: 1, r2: 2, c2: 1 })
    expect(wb.value(s, 2, 1)).toBe(30)
  })
})

describe('file formats', () => {
  it('imports binary XLS sheets, Cyrillic, merges and numbers and saves an editable XLSX copy', async () => {
    const book = utils.book_new()
    const sheet = utils.aoa_to_sheet([['Заказ'], ['Чай', 123.45], ['0012', true]])
    sheet['!merges'] = [utils.decode_range('A1:B1')]
    utils.book_append_sheet(book, sheet, 'Заказы')
    utils.book_append_sheet(book, utils.aoa_to_sheet([['Второй лист']]), 'Итоги')
    const bytes = new Uint8Array(write(book, { type: 'array', bookType: 'biff8' }))
    const { wb } = await importXls(bytes, 'ru-RU')
    expect(wb.sheets.map((s) => s.name)).toEqual(['Заказы', 'Итоги'])
    expect(wb.sheets[0].merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 1 }])
    expect(text(wb, 1, 0)).toBe('Чай')
    expect(text(wb, 2, 0)).toBe('0012')
    expect(wb.value(wb.sheets[0], 1, 1)).toBe(123.45)
    expect(wb.value(wb.sheets[0], 2, 1)).toBe(true)
    wb.setInput(wb.sheets[0], 1, 1, '456')
    const copy = (await importXlsx(await exportXlsx(wb), 'ru-RU')).wb
    expect(copy.value(copy.sheets[0], 1, 1)).toBe(456)
    expect(copy.value(copy.sheets[1], 0, 0)).toBe('Второй лист')
  })

  it('handles HTML tables exported as XLS but does not interpret damaged XLS as CSV', async () => {
    const html = '<table><tr><td>Кофе</td><td>45</td></tr></table>'
    const { wb } = await importXls(new TextEncoder().encode(html), 'ru-RU')
    expect(text(wb, 0, 0)).toBe('Кофе')
    expect(wb.value(wb.sheets[0], 0, 1)).toBe(45)
    await expect(importXls(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), 'ru-RU')).rejects.toThrow()
  })

  it('round-trips xlsx with styles, merges, widths and formulas', async () => {
    const wb = new Workbook('ru-RU')
    const s = wb.sheets[0]
    wb.setInput(s, 0, 0, 'Итого')
    wb.setInput(s, 0, 1, '1 234,5')
    wb.setInput(s, 1, 1, '=B1*2')
    wb.setInput(s, 2, 0, '01.03.2024')
    wb.applyStyle(s, [{ r1: 0, c1: 0, r2: 0, c2: 1 }], { b: 1, bg: '#ffeeaa', color: '#cc0000' })
    wb.applyStyle(s, [{ r1: 1, c1: 1, r2: 1, c2: 1 }], { fmt: '0.00%' })
    wb.merge(s, { r1: 3, c1: 0, r2: 3, c2: 2 })
    wb.setColWidth(s, [0], 140)
    wb.applyStyle(s, [{ r1: 5, c1: 3, r2: 6, c2: 4 }], { bg: '#00ff00', bb: { s: 'thin', c: '#000000' } })
    wb.setRowHeight(s, [9], 48)
    wb.setFreeze(s, 1, 0)
    const second = wb.addSheet('Данные')
    wb.setInput(second, 0, 0, `=${s.name}!B1`)
    const bytes = await exportXlsx(wb)
    const back = (await importXlsx(bytes, 'ru-RU')).wb
    const t = back.sheets[0]
    expect(back.sheets.map((x) => x.name)).toEqual([s.name, 'Данные'])
    expect(back.value(t, 0, 1)).toBe(1234.5)
    expect(back.raw(t, 1, 1)).toBe('=B1*2')
    expect(back.value(t, 1, 1)).toBe(2469)
    expect(back.styleAt(t, 0, 0)).toMatchObject({ b: 1, bg: '#ffeeaa', color: '#cc0000' })
    expect(back.styleAt(t, 1, 1).fmt).toBe('0.00%')
    expect(back.display(t, 2, 0).t).toBe('01.03.2024')
    expect(t.merges).toEqual([{ r1: 3, c1: 0, r2: 3, c2: 2 }])
    expect(t.cols.size(0)).toBeGreaterThan(130)
    expect(t.freezeR).toBe(1)
    expect(back.styleAt(t, 6, 4)).toMatchObject({ bg: '#00ff00', bb: { s: 'thin' } })
    expect(t.rows.size(9)).toBe(48)
    expect(back.value(back.sheets[1], 0, 0)).toBe(1234.5)
  })

  it('reads and writes csv', () => {
    const wb = importCsv('Имя;Цена\nЧай;"1,5"\n"Кофе; крепкий";200\n', 'ru-RU')
    const s = wb.sheets[0]
    expect(wb.value(s, 1, 1)).toBe(1.5)
    expect(wb.value(s, 2, 0)).toBe('Кофе; крепкий')
    const out = exportCsv(wb, s)
    expect(out).toContain('"Кофе; крепкий";200')
  })

  it('round-trips charts as DrawingML, including data on another sheet', async () => {
    const wb = new Workbook('ru-RU')
    const s = wb.sheets[0]
    const rows = [['Товар', 'Продано', 'План'], ['Чай', 5, 7], ['Кофе', 9, 8], ['Сок', 3, 4]]
    rows.forEach((row, r) => row.forEach((v, c) => wb.setInput(s, r, c, String(v))))
    wb.setColWidth(s, [0], 100)
    const report = wb.addSheet('Отчёт')
    const base = { id: '', title: '', legend: true, x: 0, y: 0, w: 400, h: 250 }
    s.charts.push({ ...base, id: 'a', type: 'col', title: 'Продажи & <план>', range: { r1: 0, c1: 0, r2: 3, c2: 2 }, x: 220, y: 60, stacked: true })
    s.charts.push({ ...base, id: 'b', type: 'pie', range: { r1: 0, c1: 0, r2: 3, c2: 1 }, legend: false })
    report.charts.push({ ...base, id: 'c', type: 'line', range: { r1: 0, c1: 0, r2: 3, c2: 2 }, src: s.name })
    const bytes = await exportXlsx(wb)

    const zip = await JSZip.loadAsync(bytes)
    const parts = Object.keys(zip.files).filter((n) => /^xl\/(charts|drawings)\/[^_]*\.xml$/.test(n))
    expect(parts.length).toBe(5)
    for (const name of [...parts, '[Content_Types].xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/_rels/sheet1.xml.rels']) {
      const parser = new SaxesParser()
      parser.on('error', (e) => {
        throw new Error(`${name}: ${e.message}`)
      })
      parser.write(await zip.file(name)!.async('string')).close()
    }

    const back = (await importXlsx(bytes, 'ru-RU')).wb
    const [a, b] = back.sheets[0].charts
    expect(a).toMatchObject({ type: 'col', title: 'Продажи & <план>', legend: true, stacked: true, range: { r1: 0, c1: 0, r2: 3, c2: 2 } })
    expect(a.w).toBe(400)
    expect(a.x).toBe(220)
    expect(b).toMatchObject({ type: 'pie', legend: false, range: { r1: 0, c1: 0, r2: 3, c2: 1 } })
    expect(back.sheets[1].charts[0]).toMatchObject({ type: 'line', src: back.sheets[0].name })
  })
})
