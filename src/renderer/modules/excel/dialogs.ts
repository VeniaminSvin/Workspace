import { h } from '../../core/dom'
import { getLang, t } from '../../core/i18n'
import { modal, promptDialog } from '../../core/modal'
import type { CfRule, ChartDef } from './engine'
import { FUNCTION_INFO } from './functions'
import { MAX_COLS, MAX_ROWS, colName, parseRange, rangeStr, type Rect } from './model'
import { field, select } from './ui'

const labelOf = (key: string): string => t(key)

export async function sortDialog(rect: Rect, headerGuess: boolean, label: (c: number) => string): Promise<{ col: number; asc: boolean; header: boolean } | null> {
  const cols = Array.from({ length: Math.min(200, rect.c2 - rect.c1 + 1) }, (_, i) => rect.c1 + i)
  const header = h('input', { type: 'checkbox', checked: headerGuess }) as HTMLInputElement
  const col = select(
    cols.map((c) => [String(c), label(c)]),
    String(cols[0])
  )
  const order = select(
    [
      ['asc', labelOf('xl.sort.dlgAsc')],
      ['desc', labelOf('xl.sort.dlgDesc')]
    ],
    'asc'
  )
  const refresh = (): void => {
    const hd = header.checked
    void hd
  }
  header.addEventListener('change', refresh)
  const m = modal({
    title: t('xl.sort.title'),
    width: 420,
    body: h('div', { class: 'xl-form' }, field(t('xl.sort.by'), col), field(t('xl.sort.order'), order), h('label', { class: 'xl-check' }, header, h('span', null, t('xl.sort.header')))),
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: t('common.ok'), primary: true }
    ]
  })
  if ((await m.result) !== 'ok') return null
  return { col: parseInt(col.value, 10), asc: order.value === 'asc', header: header.checked }
}

export async function functionDialog(names: string[]): Promise<string | null> {
  const lang = getLang()
  const search = h('input', { class: 'input', type: 'text', placeholder: t('xl.fn.search') }) as HTMLInputElement
  const list = h('div', { class: 'xl-fn-list' })
  const info = h('div', { class: 'xl-fn-info' })
  let current: string | null = null
  const m = modal({
    title: t('xl.fn.title'),
    width: 520,
    body: h('div', { class: 'xl-form' }, search, list, info),
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: t('common.ok'), primary: true }
    ]
  })
  const render = (): void => {
    const q = search.value.trim().toUpperCase()
    const popular = Object.keys(FUNCTION_INFO)
    const shown = (q ? names.filter((n) => n.includes(q)) : [...popular, ...names.filter((n) => !FUNCTION_INFO[n])]).slice(0, 300)
    list.replaceChildren(
      ...shown.map((n) =>
        h(
          'button',
          {
            class: `xl-fn-item ${n === current ? 'on' : ''}`,
            onclick: () => {
              current = n
              render()
            },
            ondblclick: () => m.close('ok')
          },
          n
        )
      )
    )
    const inf = current ? FUNCTION_INFO[current] : undefined
    info.replaceChildren(...(current ? [h('div', { class: 'xl-fn-syntax' }, inf ? inf[0] : `${current}(…)`), h('div', { class: 'muted' }, inf ? (lang === 'ru' ? inf[1] : inf[2]) : '')] : [h('div', { class: 'muted' }, t('xl.fn.pick'))]))
  }
  search.addEventListener('input', render)
  render()
  const r = await m.result
  return r === 'ok' ? current : null
}

export interface CfInput {
  rule: Omit<CfRule, 'id' | 'range'>
}

export async function cfDialog(kind: string, hasRange: string): Promise<CfInput | null> {
  const isScale = kind === 'scale2' || kind === 'scale3'
  const types: [string, string][] = [
    ['gt', t('xl.cf.gt')],
    ['lt', t('xl.cf.lt')],
    ['between', t('xl.cf.between')],
    ['eq', t('xl.cf.eq')],
    ['contains', t('xl.cf.contains')],
    ['dup', t('xl.cf.dup')],
    ['unique', t('xl.cf.unique')],
    ['top', t('xl.cf.top')],
    ['bottom', t('xl.cf.bottom')],
    ['expr', t('xl.cf.expr')]
  ]
  const type = select(types, ['gt', 'lt', 'between', 'eq', 'contains', 'dup', 'unique', 'top', 'bottom', 'expr'].includes(kind) ? kind : 'gt')
  const v1 = h('input', { class: 'input', type: 'text', value: kind === 'top' || kind === 'bottom' ? '10' : '' }) as HTMLInputElement
  const v2 = h('input', { class: 'input', type: 'text' }) as HTMLInputElement
  const preset = select(
    [
      ['redLight', t('xl.cf.p.redLight')],
      ['yellow', t('xl.cf.p.yellow')],
      ['green', t('xl.cf.p.green')],
      ['redText', t('xl.cf.p.redText')],
      ['bold', t('xl.cf.p.bold')],
      ['custom', t('xl.cf.p.custom')]
    ],
    'redLight'
  )
  const bg = h('input', { type: 'color', value: '#ffc7ce' }) as HTMLInputElement
  const fg = h('input', { type: 'color', value: '#9c0006' }) as HTMLInputElement
  const c1 = h('input', { type: 'color', value: '#f8696b' }) as HTMLInputElement
  const c2 = h('input', { type: 'color', value: '#ffeb84' }) as HTMLInputElement
  const c3 = h('input', { type: 'color', value: '#63be7b' }) as HTMLInputElement
  const barColor = h('input', { type: 'color', value: '#638ec6' }) as HTMLInputElement
  const presets: Record<string, { bg?: string; color?: string; b?: 1 }> = {
    redLight: { bg: '#ffc7ce', color: '#9c0006' },
    yellow: { bg: '#ffeb9c', color: '#9c5700' },
    green: { bg: '#c6efce', color: '#006100' },
    redText: { color: '#9c0006' },
    bold: { b: 1 }
  }
  const valueRow = h('div', { class: 'xl-row' }, v1, v2)
  const styleRow = h('div', { class: 'xl-form' }, field(t('xl.cf.format'), preset), h('div', { class: 'xl-row' }, h('label', null, t('xl.cf.fill')), bg, h('label', null, t('xl.cf.font')), fg))
  const scaleRow = h('div', { class: 'xl-row' }, c1, kind === 'scale3' ? c2 : h('span'), c3)
  const barRow = h('div', { class: 'xl-row' }, h('label', null, t('xl.cf.barColor')), barColor)
  const body = h('div', { class: 'xl-form' })
  if (isScale) body.append(field(t('xl.cf.scaleColors'), scaleRow))
  else if (kind === 'bar') body.append(barRow)
  else {
    body.append(field(t('xl.cf.rule'), type), field(t('xl.cf.value'), valueRow), styleRow)
    const syncType = (): void => {
      const v = type.value
      v1.hidden = v === 'dup' || v === 'unique'
      v2.hidden = v !== 'between'
      v1.placeholder = v === 'expr' ? t('xl.cf.exprHint') : ''
    }
    type.addEventListener('change', syncType)
    syncType()
    preset.addEventListener('change', () => {
      const p = presets[preset.value]
      if (p) {
        bg.value = p.bg ?? '#ffffff'
        fg.value = p.color ?? '#000000'
      }
    })
  }
  const m = modal({
    title: t('xl.cf.title'),
    width: 460,
    body,
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: t('common.ok'), primary: true }
    ]
  })
  void hasRange
  if ((await m.result) !== 'ok') return null
  if (isScale) return { rule: { type: kind as 'scale2' | 'scale3', colors: kind === 'scale3' ? [c1.value, c2.value, c3.value] : [c1.value, c3.value] } }
  if (kind === 'bar') return { rule: { type: 'bar', colors: [barColor.value] } }
  const p = presets[preset.value]
  const style = preset.value === 'custom' || !p ? { bg: bg.value, color: fg.value } : { ...p }
  const v = type.value
  const base = { style }
  if (v === 'dup' || v === 'unique') return { rule: { ...base, type: v } }
  if (v === 'top' || v === 'bottom') return { rule: { ...base, type: v, v1: v1.value || '10' } }
  if (v === 'expr') return { rule: { ...base, type: 'expr', v1: v1.value } }
  if (v === 'contains') return { rule: { ...base, type: 'text', op: 'contains', v1: v1.value } }
  return { rule: { ...base, type: 'cell', op: v as CfRule['op'], v1: v1.value, v2: v2.value } }
}

export async function chartDialog(existing: ChartDef | null, range: Rect): Promise<Pick<ChartDef, 'type' | 'title' | 'range' | 'legend' | 'stacked'> | null> {
  const type = select(
    [
      ['col', t('xl.chart.col')],
      ['bar', t('xl.chart.bar')],
      ['line', t('xl.chart.line')],
      ['area', t('xl.chart.area')],
      ['pie', t('xl.chart.pie')],
      ['doughnut', t('xl.chart.doughnut')],
      ['scatter', t('xl.chart.scatter')]
    ],
    existing?.type ?? 'col'
  )
  const title = h('input', { class: 'input', type: 'text', value: existing?.title ?? '' }) as HTMLInputElement
  const rangeIn = h('input', { class: 'input', type: 'text', value: rangeStr(existing?.range ?? range) }) as HTMLInputElement
  const legend = h('input', { type: 'checkbox', checked: existing?.legend ?? true }) as HTMLInputElement
  const stacked = h('input', { type: 'checkbox', checked: existing?.stacked ?? false }) as HTMLInputElement
  const m = modal({
    title: existing?.id ? t('xl.chart.edit') : t('xl.chart.new'),
    width: 440,
    body: h(
      'div',
      { class: 'xl-form' },
      field(t('xl.chart.type'), type),
      field(t('xl.chart.range'), rangeIn),
      field(t('xl.chart.titleLabel'), title),
      h('label', { class: 'xl-check' }, legend, h('span', null, t('xl.chart.legend'))),
      h('label', { class: 'xl-check' }, stacked, h('span', null, t('xl.chart.stacked')))
    ),
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: t('common.ok'), primary: true }
    ]
  })
  const r = await m.result
  if (r !== 'ok') return null
  const rg = parseRange(rangeIn.value.replace(/^.*!/, ''))
  if (!rg || rg.r2 < rg.r1 || rg.c2 < rg.c1 || rg.r2 >= MAX_ROWS || rg.c2 >= MAX_COLS) return null
  return { type: type.value as ChartDef['type'], title: title.value, range: rg, legend: legend.checked, stacked: stacked.checked }
}

export async function askNumber(title: string, label: string, value: number): Promise<number | null> {
  const v = await promptDialog({ title, label, value: String(value), okLabel: t('common.ok') })
  if (v === null) return null
  const n = parseFloat(v.replace(',', '.'))
  return Number.isFinite(n) && n > 0 ? n : null
}

export async function askText(title: string, label: string, value: string): Promise<string | null> {
  return promptDialog({ title, label, value, okLabel: t('common.ok') })
}

export const colLabel = (c: number): string => `${t('xl.column')} ${colName(c)}`
