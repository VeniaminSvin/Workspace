import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = join(__dirname, '..', 'src', 'renderer', 'modules', 'excel')

describe('excel locale', () => {
  it('defines every xl.* key used in sources', () => {
    const dict = readFileSync(join(__dirname, '..', 'src', 'renderer', 'locales', 'excel.ts'), 'utf8')
    const defined = new Set([...dict.matchAll(/^\s*'(xl\.[A-Za-z0-9_.]+)':/gm)].map((m) => m[1]))
    const used = new Set<string>()
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const src = readFileSync(join(dir, f), 'utf8')
      for (const m of src.matchAll(/'(xl\.[A-Za-z0-9_.]+)'/g)) used.add(m[1])
    }
    const dynamic = ['b.all', 'b.outer', 'b.thickOuter', 'b.top', 'b.bottom', 'b.left', 'b.right', 'b.bottomThick', 'b.doubleBottom', 'b.none', 'warn.images', 'warn.validation', 'warn.charts']
    for (const k of dynamic) used.add(`xl.${k}`)
    const missing = [...used].filter((k) => !defined.has(k))
    expect(missing).toEqual([])
  })
})

describe('vector locale', () => {
  it('defines every vec.* key used in sources', () => {
    const vdir = join(__dirname, '..', 'src', 'renderer', 'modules', 'vector')
    const dict = readFileSync(join(__dirname, '..', 'src', 'renderer', 'locales', 'vector.ts'), 'utf8')
    const defined = new Set([...dict.matchAll(/^\s*'(vec\.[A-Za-z0-9_.]+)':/gm)].map((m) => m[1]))
    const used = new Set<string>()
    for (const f of readdirSync(vdir).filter((n) => n.endsWith('.ts'))) {
      const src = readFileSync(join(vdir, f), 'utf8')
      for (const m of src.matchAll(/'(vec\.[A-Za-z0-9_.]+)'/g)) used.add(m[1])
    }
    for (const n of ['frame', 'group', 'rect', 'ellipse', 'path', 'text', 'image']) used.add(`vec.name.${n}`)
    for (const n of ['select', 'hand', 'frame', 'rect', 'ellipse', 'line', 'pen', 'text']) {
      used.add(`vec.tool.${n}`)
      used.add(`vec.tool.${n}.d`)
    }
    const missing = [...used].filter((k) => !defined.has(k))
    expect(missing).toEqual([])
  })
})
