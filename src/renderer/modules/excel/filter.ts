import { h } from '../../core/dom'
import { t, bind } from '../../core/i18n'
import { popover } from '../../core/popover'
import type { SheetMeta, Workbook } from './engine'
import type { Rect } from './model'

/** Пересчитывает скрытые строки по условиям автофильтра */
export function applyFilter(wb: Workbook, m: SheetMeta): void {
  const f = m.filter
  if (!f) return
  wb.tx('filter', m, () => {
    const rect = f.rect
    const visible = (r: number): boolean => {
      for (const [col, allowed] of f.cols) if (!allowed.has(wb.display(m, r, col).t)) return false
      return true
    }
    for (let r = rect.r1 + 1; r <= rect.r2; r++) {
      if (visible(r)) m.rows.hidden.delete(r)
      else m.rows.hidden.add(r)
    }
    m.rows.touch()
  })
}

export function toggleFilter(wb: Workbook, m: SheetMeta, region: Rect): void {
  wb.tx('filter', m, () => {
    if (m.filter) {
      const r = m.filter.rect
      for (let i = r.r1 + 1; i <= r.r2; i++) m.rows.hidden.delete(i)
      m.rows.touch()
      m.filter = null
    } else m.filter = { rect: { ...region }, cols: new Map() }
  })
}

export function clearFilters(wb: Workbook, m: SheetMeta): void {
  if (!m.filter) return
  m.filter.cols.clear()
  applyFilter(wb, m)
}

export function filterPopup(anchor: DOMRect, wb: Workbook, m: SheetMeta, col: number, sort: (asc: boolean) => void): void {
  const f = m.filter
  if (!f) return
  const counts = new Map<string, number>()
  for (let r = f.rect.r1 + 1; r <= f.rect.r2; r++) {
    const text = wb.display(m, r, col).t
    counts.set(text, (counts.get(text) ?? 0) + 1)
  }
  const values = [...counts.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
  const allowed = f.cols.get(col)
  const checked = new Set<string>(allowed ?? values)
  const search = h('input', { class: 'input', type: 'text' }) as HTMLInputElement
  bind(search, 'xl.filter.search', 'placeholder')
  const list = h('div', { class: 'xl-filter-list' })
  const allBox = h('input', { type: 'checkbox' }) as HTMLInputElement

  const render = (): void => {
    const q = search.value.trim().toLowerCase()
    const shown = values.filter((v) => !q || v.toLowerCase().includes(q))
    allBox.checked = shown.length > 0 && shown.every((v) => checked.has(v))
    list.replaceChildren(
      ...shown.map((v) => {
        const cb = h('input', { type: 'checkbox', checked: checked.has(v) }) as HTMLInputElement
        cb.addEventListener('change', () => {
          if (cb.checked) checked.add(v)
          else checked.delete(v)
          allBox.checked = shown.every((x) => checked.has(x))
        })
        return h('label', { class: 'xl-filter-item' }, cb, h('span', null, v === '' ? t('xl.filter.blank') : v), h('span', { class: 'muted' }, String(counts.get(v) ?? '')))
      })
    )
  }
  allBox.addEventListener('change', () => {
    const q = search.value.trim().toLowerCase()
    for (const v of values) if (!q || v.toLowerCase().includes(q)) allBox.checked ? checked.add(v) : checked.delete(v)
    render()
  })
  search.addEventListener('input', render)
  render()

  let close = (): void => {}
  const apply = (): void => {
    close()
    if (values.every((v) => checked.has(v))) f.cols.delete(col)
    else f.cols.set(col, new Set(checked))
    applyFilter(wb, m)
  }
  const body = h(
    'div',
    { class: 'xl-filter' },
    h(
      'div',
      { class: 'xl-filter-sort' },
      bind(h('button', { class: 'btn', onclick: () => (close(), sort(true)) }), 'xl.filter.asc'),
      bind(h('button', { class: 'btn', onclick: () => (close(), sort(false)) }), 'xl.filter.desc')
    ),
    search,
    h('label', { class: 'xl-filter-item all' }, allBox, bind(h('span'), 'xl.filter.all')),
    list,
    h(
      'div',
      { class: 'xl-filter-foot' },
      f.cols.has(col)
        ? bind(
            h('button', {
              class: 'btn',
              onclick: () => {
                close()
                f.cols.delete(col)
                applyFilter(wb, m)
              }
            }),
            'xl.filter.clear'
          )
        : h('span'),
      bind(h('button', { class: 'btn primary', onclick: apply }), 'common.ok')
    )
  )
  const stub = { getBoundingClientRect: () => anchor, contains: () => false } as unknown as HTMLElement
  close = popover(stub, body, { className: 'xl-filter-pop' })
  search.focus()
}

/** Диапазон данных вокруг ячейки (для фильтра, сортировки, диаграмм) */
export function dataRegion(wb: Workbook, m: SheetMeta, r: number, c: number): Rect {
  const used = wb.usedRange(m)
  const has = (rr: number, cc: number): boolean => rr >= 0 && cc >= 0 && rr < used.rows && cc < used.cols && wb.raw(m, rr, cc) !== null
  let rc: Rect = { r1: r, c1: c, r2: r, c2: c }
  if (!has(r, c) && !has(r - 1, c) && !has(r + 1, c) && !has(r, c - 1) && !has(r, c + 1)) return rc
  let grown = true
  while (grown) {
    grown = false
    const rowHas = (rr: number): boolean => {
      for (let cc = Math.max(0, rc.c1 - 1); cc <= Math.min(used.cols - 1, rc.c2 + 1); cc++) if (has(rr, cc)) return true
      return false
    }
    const colHas = (cc: number): boolean => {
      for (let rr = Math.max(0, rc.r1 - 1); rr <= Math.min(used.rows - 1, rc.r2 + 1); rr++) if (has(rr, cc)) return true
      return false
    }
    if (rc.r1 > 0 && rowHas(rc.r1 - 1)) (rc.r1--, (grown = true))
    if (rc.r2 < used.rows - 1 && rowHas(rc.r2 + 1)) (rc.r2++, (grown = true))
    if (rc.c1 > 0 && colHas(rc.c1 - 1)) (rc.c1--, (grown = true))
    if (rc.c2 < used.cols - 1 && colHas(rc.c2 + 1)) (rc.c2++, (grown = true))
  }
  return rc
}
