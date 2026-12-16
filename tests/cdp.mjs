// Небольшой помощник: управляет запущенным приложением через DevTools Protocol (нужен запуск с --remote-debugging-port=9222)
import { writeFileSync } from 'node:fs'

const port = process.env.CDP_PORT ?? '9222'
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('no page target')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 0
const pending = new Map()
ws.onmessage = (m) => {
  const d = JSON.parse(m.data)
  if (d.id && pending.has(d.id)) {
    pending.get(d.id)(d)
    pending.delete(d.id)
  }
}
const send = (method, params = {}) =>
  new Promise((res) => {
    const i = ++id
    pending.set(i, res)
    ws.send(JSON.stringify({ id: i, method, params }))
  })

const [, , cmd, ...args] = process.argv
if (cmd === 'eval') {
  const r = await send('Runtime.evaluate', { expression: args[0], awaitPromise: true, returnByValue: true })
  console.log(JSON.stringify(r.result?.result?.value ?? r.result, null, 2))
  if (r.result?.exceptionDetails) console.log('EXC', JSON.stringify(r.result.exceptionDetails))
} else if (cmd === 'shot') {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(args[0], Buffer.from(r.result.data, 'base64'))
  console.log('saved', args[0])
} else if (cmd === 'key') {
  // key <type> <code> <key> [modifiers]
  const [type, code, key, mods = '0'] = args
  await send('Input.dispatchKeyEvent', { type, code, key, modifiers: Number(mods) })
} else if (cmd === 'click') {
  const [x, y] = args.map(Number)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
} else if (cmd === 'dblclick') {
  const [x, y] = args.map(Number)
  for (const n of [1, 2]) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: n })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: n })
  }
} else if (cmd === 'move') {
  const [x, y] = args.map(Number)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
} else if (cmd === 'drag') {
  const [x1, y1, x2, y2] = args.map(Number)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 })
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / 8, y: y1 + ((y2 - y1) * i) / 8, button: 'left', buttons: 1 })
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 })
} else if (cmd === 'text') {
  await send('Input.insertText', { text: args[0] })
} else if (cmd === 'keys') {
  // keys "text{Enter}{Ctrl+C}{Shift+Down}" — последовательность нажатий
  const VK = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, Left: 37, Up: 38, Right: 39, Down: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, Space: 32, F2: 113, F4: 115, F9: 120 }
  const KEY = { Left: 'ArrowLeft', Up: 'ArrowUp', Right: 'ArrowRight', Down: 'ArrowDown', Space: ' ' }
  const tokens = [...args[0].matchAll(/\{([^}]+)\}|([\s\S])/g)]
  for (const tk of tokens) {
    let mods = 0
    let name = tk[2]
    if (tk[1]) {
      const parts = tk[1].split('+')
      name = parts.pop()
      for (const p of parts) mods |= p === 'Ctrl' ? 2 : p === 'Shift' ? 8 : p === 'Alt' ? 1 : 0
    }
    const special = VK[name] !== undefined
    const key = special ? (KEY[name] ?? name) : name
    const vk = special ? VK[name] : /^[a-z0-9]$/i.test(name) ? name.toUpperCase().charCodeAt(0) : 0
    const text = special ? (name === 'Enter' ? '\r' : name === 'Space' ? ' ' : undefined) : mods & 2 ? undefined : name
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', modifiers: mods, key, code: special ? name : name.length === 1 ? (/[a-z]/i.test(name) ? 'Key' + name.toUpperCase() : /\d/.test(name) ? 'Digit' + name : '') : name, windowsVirtualKeyCode: vk, text, unmodifiedText: text })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: mods, key, code: special ? name : '', windowsVirtualKeyCode: vk })
  }
} else if (cmd === 'console') {
  await send('Runtime.enable')
  await send('Log.enable')
  const until = Date.now() + Number(args[0] ?? 3000)
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.method === 'Runtime.consoleAPICalled') console.log('[console]', d.params.type, d.params.args.map((a) => a.value ?? a.description).join(' '))
    if (d.method === 'Runtime.exceptionThrown') console.log('[exception]', JSON.stringify(d.params.exceptionDetails).slice(0, 600))
    if (d.method === 'Log.entryAdded') console.log('[log]', d.params.entry.level, d.params.entry.text)
  }
  await new Promise((r) => setTimeout(r, until - Date.now()))
}
ws.close()
process.exit(0)
