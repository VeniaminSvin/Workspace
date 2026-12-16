import { DetailedCellError } from 'hyperformula'
import type { ChartDef, SheetMeta, Workbook } from './engine'

interface Series {
  name: string
  values: (number | null)[]
}

export interface ChartData {
  cats: string[]
  series: Series[]
  numericCats: number[] | null
}

export interface ChartLayout {
  /** первая строка диапазона — названия рядов */
  header: boolean
  textCats: boolean
  /** столбец с категориями (или значениями X) либо null, если категорий нет */
  catCol: number | null
  rStart: number
  cStart: number
}

/** Лист, из которого диаграмма берёт данные */
export function chartSource(wb: Workbook, owner: SheetMeta, def: ChartDef): SheetMeta {
  return (def.src && wb.sheets.find((s) => s.name === def.src)) || owner
}

const cellValue = (wb: Workbook, m: SheetMeta, r: number, c: number): number | string | boolean | null => {
  const v = wb.value(m, r, c)
  return v instanceof DetailedCellError ? null : v
}

/** Как читать диапазон: заголовок — первая строка (если текст), категории — первый столбец */
export function chartLayout(wb: Workbook, m: SheetMeta, def: ChartDef): ChartLayout {
  const g = def.range
  const head = Array.from({ length: g.c2 - g.c1 + 1 }, (_, i) => cellValue(wb, m, g.r1, g.c1 + i))
  const header = g.r2 > g.r1 && head.some((v) => typeof v === 'string' && v !== '') && head.every((v) => typeof v !== 'number')
  const rStart = g.r1 + (header ? 1 : 0)
  const textCats = Array.from({ length: g.r2 - rStart + 1 }, (_, i) => cellValue(wb, m, rStart + i, g.c1)).some((v) => typeof v === 'string' && v !== '')
  const catCol = g.c2 > g.c1 || textCats ? g.c1 : null
  return { header, textCats, catCol, rStart, cStart: catCol === null ? g.c1 : g.c1 + 1 }
}

export function readChartData(wb: Workbook, owner: SheetMeta, def: ChartDef): ChartData {
  const g = def.range
  const m = chartSource(wb, owner, def)
  const lay = chartLayout(wb, m, def)
  const cats: string[] = []
  const nums: number[] = []
  for (let r = lay.rStart; r <= g.r2; r++) {
    const i = r - lay.rStart + 1
    if (lay.catCol === null) {
      cats.push(String(i))
      nums.push(i)
    } else {
      const v = cellValue(wb, m, r, lay.catCol)
      cats.push(wb.display(m, r, lay.catCol).t)
      nums.push(typeof v === 'number' ? v : i)
    }
  }
  const series: Series[] = []
  for (let c = lay.cStart; c <= g.c2; c++) {
    const name = lay.header ? String(cellValue(wb, m, g.r1, c) ?? '') : `${c - lay.cStart + 1}`
    const values: (number | null)[] = []
    for (let r = lay.rStart; r <= g.r2; r++) {
      const v = cellValue(wb, m, r, c)
      values.push(typeof v === 'number' ? v : null)
    }
    series.push({ name, values })
  }
  return { cats, series, numericCats: lay.textCats || lay.catCol === null ? null : nums }
}
