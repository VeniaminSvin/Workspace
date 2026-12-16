import { h } from '../../core/dom'
import { t, bind } from '../../core/i18n'
import { modal } from '../../core/modal'
import { icon } from '../../core/icons'
import { getSettings, patchSettings } from '../../core/state'
import type { SavedSignature } from '../../../shared/types'
import { uid } from '../../core/dom'

export interface SignatureChoice {
  dataUrl: string
  width: number
  height: number
}

const COLORS = ['#111111', '#1d4ed8', '#b91c1c']

// Обрезает прозрачные поля вокруг нарисованной подписи
function trim(canvas: HTMLCanvasElement): SignatureChoice | null {
  const ctx = canvas.getContext('2d')!
  const { width, height } = canvas
  const data = ctx.getImageData(0, 0, width, height).data
  let x1 = width
  let y1 = height
  let x2 = -1
  let y2 = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x1) x1 = x
        if (x > x2) x2 = x
        if (y < y1) y1 = y
        if (y > y2) y2 = y
      }
    }
  }
  if (x2 < 0) return null
  const pad = 6
  x1 = Math.max(0, x1 - pad)
  y1 = Math.max(0, y1 - pad)
  x2 = Math.min(width - 1, x2 + pad)
  y2 = Math.min(height - 1, y2 + pad)
  const w = x2 - x1 + 1
  const hh = y2 - y1 + 1
  const out = document.createElement('canvas')
  out.width = w
  out.height = hh
  out.getContext('2d')!.drawImage(canvas, x1, y1, w, hh, 0, 0, w, hh)
  return { dataUrl: out.toDataURL('image/png'), width: w, height: hh }
}

/** Диалог рисования подписи. Возвращает выбранную подпись или null. */
export async function drawSignature(): Promise<SignatureChoice | null> {
  const cssW = 520
  const cssH = 200
  const dpr = window.devicePixelRatio || 1
  const canvas = h('canvas', { class: 'sig-canvas' })
  canvas.width = cssW * dpr
  canvas.height = cssH * dpr
  canvas.style.width = `${cssW}px`
  canvas.style.height = `${cssH}px`
  const ctx = canvas.getContext('2d')!
  ctx.scale(dpr, dpr)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  let color = COLORS[0]
  let drawing = false
  let last: [number, number] | null = null
  let prevMid: [number, number] = [0, 0]
  let hasInk = false

  const hint = bind(h('div', { class: 'sig-hint' }), 'pdf.sig.drawHere')
  const pos = (e: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId)
    drawing = true
    last = pos(e)
    prevMid = last
    hasInk = true
    hint.style.display = 'none'
    ctx.strokeStyle = color
    ctx.lineWidth = 2.6
    ctx.beginPath()
    ctx.moveTo(last[0], last[1])
    ctx.lineTo(last[0] + 0.01, last[1] + 0.01)
    ctx.stroke()
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing || !last) return
    const p = pos(e)
    const mx = (last[0] + p[0]) / 2
    const my = (last[1] + p[1]) / 2
    ctx.strokeStyle = color
    ctx.beginPath()
    ctx.moveTo(prevMid[0], prevMid[1])
    ctx.quadraticCurveTo(last[0], last[1], mx, my)
    ctx.stroke()
    prevMid = [mx, my]
    last = p
  })
  const stop = (): void => {
    if (drawing && last) {
      ctx.strokeStyle = color
      ctx.beginPath()
      ctx.moveTo(prevMid[0], prevMid[1])
      ctx.lineTo(last[0], last[1])
      ctx.stroke()
    }
    drawing = false
    last = null
  }
  canvas.addEventListener('pointerup', stop)
  canvas.addEventListener('pointercancel', stop)

  const swatches = COLORS.map((c) =>
    h('button', {
      class: `sig-color ${c === color ? 'on' : ''}`,
      style: `background:${c}`,
      onclick: (e: Event) => {
        color = c
        swatches.forEach((s) => s.classList.remove('on'))
        ;(e.currentTarget as HTMLElement).classList.add('on')
      }
    })
  )
  const save = h('input', { type: 'checkbox', checked: true, id: 'sig-save' })
  const clearBtn = h(
    'button',
    {
      class: 'btn',
      onclick: () => {
        ctx.clearRect(0, 0, cssW, cssH)
        hasInk = false
        hint.style.display = ''
      }
    },
    h('span', { html: icon('eraser', 16) }),
    bind(h('span'), 'pdf.sig.clear')
  )

  const m = modal({
    title: t('pdf.sig.title'),
    width: 580,
    body: h(
      'div',
      { class: 'sig-body' },
      h('div', { class: 'sig-pad' }, canvas, hint, h('div', { class: 'sig-line' })),
      h('div', { class: 'sig-tools' }, h('div', { class: 'sig-colors' }, swatches), clearBtn),
      h('label', { class: 'check', for: 'sig-save' }, save, bind(h('span'), 'pdf.sig.remember'))
    ),
    buttons: [
      { key: 'cancel', label: t('common.cancel') },
      { key: 'ok', label: t('pdf.sig.use'), primary: true }
    ]
  })
  const r = await m.result
  if (r !== 'ok' || !hasInk) return null
  const trimmed = trim(canvas)
  if (!trimmed) return null
  // уменьшаем до разумного размера, чтобы не раздувать файл
  const maxW = 600
  let result = trimmed
  if (trimmed.width > maxW) {
    const img = new Image()
    await new Promise<void>((res) => {
      img.onload = () => res()
      img.src = trimmed.dataUrl
    })
    const s = maxW / trimmed.width
    const c = document.createElement('canvas')
    c.width = maxW
    c.height = Math.round(trimmed.height * s)
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    result = { dataUrl: c.toDataURL('image/png'), width: c.width, height: c.height }
  }
  if (save.checked) {
    const list = getSettings().signatures.slice()
    const sig: SavedSignature = { id: uid('sig'), name: `#${list.length + 1}`, ...result }
    await patchSettings({ signatures: [...list, sig].slice(-8) })
  }
  return result
}
