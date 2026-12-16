export interface HeaderFooter {
  left: string
  center: string
  right: string
}

export type PageSizeName = 'A4' | 'A3' | 'A5' | 'Letter' | 'Legal'

export interface Margins {
  top: number
  right: number
  bottom: number
  left: number
}

export interface PageSetup {
  size: PageSizeName
  landscape: boolean
  /** миллиметры */
  margins: Margins
  header: HeaderFooter
  footer: HeaderFooter
}

/** миллиметры, портретная ориентация */
export const PAGE_SIZES: Record<PageSizeName, [number, number]> = {
  A4: [210, 297],
  A3: [297, 420],
  A5: [148, 210],
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6]
}

export const MM_PX = 96 / 25.4
export const PT_PX = 96 / 72

export function emptyHF(): HeaderFooter {
  return { left: '', center: '', right: '' }
}

export function defaultPageSetup(): PageSetup {
  return {
    size: 'A4',
    landscape: false,
    margins: { top: 20, right: 20, bottom: 20, left: 25 },
    header: emptyHF(),
    footer: emptyHF()
  }
}

export function pageDims(s: PageSetup): { w: number; h: number } {
  const [w, h] = PAGE_SIZES[s.size]
  return s.landscape ? { w: h, h: w } : { w, h }
}

export function guessPageSize(wMm: number, hMm: number): { size: PageSizeName; landscape: boolean } {
  const landscape = wMm > hMm
  const [a, b] = landscape ? [hMm, wMm] : [wMm, hMm]
  let best: PageSizeName = 'A4'
  let bestD = Infinity
  for (const [name, [w, h]] of Object.entries(PAGE_SIZES) as [PageSizeName, [number, number]][]) {
    const d = Math.abs(w - a) + Math.abs(h - b)
    if (d < bestD) {
      bestD = d
      best = name
    }
  }
  return { size: best, landscape }
}

export const FONTS = [
  'Calibri',
  'Arial',
  'Times New Roman',
  'Cambria',
  'Georgia',
  'Segoe UI',
  'Verdana',
  'Tahoma',
  'Trebuchet MS',
  'Courier New',
  'Consolas',
  'Comic Sans MS'
]

export const FONT_SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72]

export const DEFAULT_FONT = 'Calibri'
export const DEFAULT_SIZE = 11

export const COLORS = [
  '#000000',
  '#434343',
  '#666666',
  '#999999',
  '#cccccc',
  '#ffffff',
  '#d92d20',
  '#f79009',
  '#fac515',
  '#17b26a',
  '#06aed4',
  '#2e90fa',
  '#6172f3',
  '#7a5af8',
  '#ee46bc',
  '#7a2e0e',
  '#054f31',
  '#1849a9'
]

export const HIGHLIGHTS = ['#fff176', '#b9f6ca', '#80d8ff', '#f8bbd0', '#ffcc80', '#d1c4e9']

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
