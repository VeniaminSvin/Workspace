import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart, ScatterChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { h } from '../../core/dom'
import { type ChartData, readChartData } from './chart-data'
import type { ChartDef, SheetMeta, Workbook } from './engine'
import { type Grid } from './grid'

echarts.use([BarChart, LineChart, PieChart, ScatterChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, CanvasRenderer])

export const CHART_COLORS = ['#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47', '#264478', '#9e480e']

export function chartOption(def: ChartDef, data: ChartData, text: string, grid: string): echarts.EChartsCoreOption {
  const base = {
    color: CHART_COLORS,
    animation: false,
    textStyle: { color: text },
    title: def.title ? { text: def.title, left: 'center', top: 6, textStyle: { color: text, fontSize: 14, fontWeight: 600 } } : undefined,
    tooltip: { trigger: def.type === 'pie' || def.type === 'doughnut' || def.type === 'scatter' ? 'item' : 'axis' },
    legend: def.legend ? { bottom: 4, textStyle: { color: text }, type: 'scroll' } : undefined
  }
  const gridBox = { left: 48, right: 20, top: def.title ? 44 : 20, bottom: def.legend ? 44 : 28, containLabel: true }
  if (def.type === 'pie' || def.type === 'doughnut') {
    const s = data.series[0]
    return {
      ...base,
      series: [
        {
          type: 'pie',
          radius: def.type === 'doughnut' ? ['40%', '68%'] : '68%',
          center: ['50%', def.title ? '54%' : '50%'],
          label: { color: text },
          data: data.cats.map((c, i) => ({ name: c, value: s?.values[i] ?? 0 }))
        }
      ]
    }
  }
  if (def.type === 'scatter') {
    const xs = data.numericCats ?? data.cats.map((_, i) => i + 1)
    return {
      ...base,
      grid: gridBox,
      xAxis: { type: 'value', axisLabel: { color: text }, splitLine: { lineStyle: { color: grid } }, scale: true },
      yAxis: { type: 'value', axisLabel: { color: text }, splitLine: { lineStyle: { color: grid } }, scale: true },
      series: data.series.map((s) => ({ type: 'scatter', name: s.name, symbolSize: 9, data: s.values.map((v, i) => [xs[i], v]) }))
    }
  }
  const horizontal = def.type === 'bar'
  const catAxis = { type: 'category', data: data.cats, axisLabel: { color: text }, axisLine: { lineStyle: { color: grid } } }
  const valAxis = { type: 'value', axisLabel: { color: text }, splitLine: { lineStyle: { color: grid } } }
  return {
    ...base,
    grid: gridBox,
    xAxis: horizontal ? valAxis : catAxis,
    yAxis: horizontal ? { ...catAxis, inverse: true } : valAxis,
    series: data.series.map((s) => ({
      type: def.type === 'col' || def.type === 'bar' ? 'bar' : 'line',
      name: s.name,
      data: s.values,
      stack: def.stacked ? 'total' : undefined,
      areaStyle: def.type === 'area' ? { opacity: 0.35 } : undefined,
      smooth: false,
      barMaxWidth: 46
    }))
  }
}

interface Item {
  def: ChartDef
  el: HTMLElement
  chart: echarts.ECharts
}

export class ChartLayer {
  readonly el = h('div', { class: 'xl-charts' })
  private items = new Map<string, Item>()
  private m: SheetMeta | null = null
  private selected: string | null = null
  private timer = 0
  private offChange: () => void

  constructor(
    private wb: Workbook,
    private grid: Grid,
    private ev: { edit(def: ChartDef): void; removed(def: ChartDef): void }
  ) {
    this.offChange = wb.onChange(() => this.refreshSoon())
  }

  destroy(): void {
    this.offChange()
    clearTimeout(this.timer)
    for (const it of this.items.values()) it.chart.dispose()
    this.items.clear()
  }

  setSheet(m: SheetMeta): void {
    this.m = m
    this.selected = null
    this.sync()
  }

  private refreshSoon(): void {
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.sync(), 60)
  }

  select(id: string | null): void {
    this.selected = id
    for (const [k, it] of this.items) it.el.classList.toggle('sel', k === id)
  }

  /** Привести DOM в соответствие с описанием диаграмм листа */
  sync(): void {
    const m = this.m
    if (!m) return
    const ids = new Set(m.charts.map((c) => c.id))
    for (const [id, it] of this.items) {
      if (!ids.has(id)) {
        it.chart.dispose()
        it.el.remove()
        this.items.delete(id)
      }
    }
    const cs = getComputedStyle(this.el)
    const text = cs.getPropertyValue('--text').trim() || '#333'
    const gridCol = cs.getPropertyValue('--border').trim() || '#ddd'
    for (const def of m.charts) {
      let it = this.items.get(def.id)
      if (!it) {
        const body = h('div', { class: 'xl-chart-body' })
        const handle = h('div', { class: 'xl-chart-handle' })
        const del = h('button', { class: 'xl-chart-del', title: '×', onclick: () => this.remove(def.id) }, '×')
        const el = h('div', { class: 'xl-chart', tabIndex: 0 }, body, handle, del)
        this.el.append(el)
        const chart = echarts.init(body, undefined, { renderer: 'canvas' })
        it = { def, el, chart }
        this.items.set(def.id, it)
        this.bind(it, handle)
      }
      it.def = def
      it.chart.setOption(chartOption(def, readChartData(this.wb, m, def), text, gridCol), true)
    }
    this.place()
  }

  /** Расставить диаграммы по прокрутке и масштабу */
  place(): void {
    const z = this.grid.z
    for (const it of this.items.values()) {
      const d = it.def
      const x = d.x * z - this.grid.scrollX
      const y = d.y * z - this.grid.scrollY
      Object.assign(it.el.style, { left: `${x}px`, top: `${y}px`, width: `${d.w * z}px`, height: `${d.h * z}px` })
      it.chart.resize()
    }
  }

  private remove(id: string): void {
    const m = this.m
    if (!m) return
    const def = m.charts.find((c) => c.id === id)
    if (!def) return
    this.wb.tx('chart', m, () => {
      m.charts = m.charts.filter((c) => c.id !== id)
    })
    this.ev.removed(def)
  }

  private bind(it: Item, handle: HTMLElement): void {
    const m = (): SheetMeta => this.m as SheetMeta
    it.el.addEventListener('mousedown', (e) => {
      if (e.target === handle || (e.target as HTMLElement).classList.contains('xl-chart-del')) return
      this.select(it.def.id)
      it.el.focus({ preventScroll: true })
      const startX = e.clientX
      const startY = e.clientY
      const { x, y } = it.def
      const z = this.grid.z
      let moved = false
      const move = (ev: MouseEvent): void => {
        moved = true
        const nx = Math.max(0, x + (ev.clientX - startX) / z)
        const ny = Math.max(0, y + (ev.clientY - startY) / z)
        it.def.x = nx
        it.def.y = ny
        this.place()
      }
      const up = (): void => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        if (!moved) return
        const nx = it.def.x
        const ny = it.def.y
        it.def.x = x
        it.def.y = y
        this.wb.tx('chart', m(), () => {
          it.def.x = Math.round(nx)
          it.def.y = Math.round(ny)
        })
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    })
    handle.addEventListener('mousedown', (e) => {
      e.stopPropagation()
      e.preventDefault()
      this.select(it.def.id)
      const startX = e.clientX
      const startY = e.clientY
      const { w, h: hh } = it.def
      const z = this.grid.z
      const move = (ev: MouseEvent): void => {
        it.def.w = Math.max(160, w + (ev.clientX - startX) / z)
        it.def.h = Math.max(110, hh + (ev.clientY - startY) / z)
        this.place()
      }
      const up = (): void => {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        const nw = it.def.w
        const nh = it.def.h
        it.def.w = w
        it.def.h = hh
        this.wb.tx('chart', m(), () => {
          it.def.w = Math.round(nw)
          it.def.h = Math.round(nh)
        })
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    })
    it.el.addEventListener('dblclick', () => this.ev.edit(it.def))
    it.el.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        this.remove(it.def.id)
      }
    })
  }
}
