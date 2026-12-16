import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'node_modules', 'pdfjs-dist')
const dst = join(root, 'src', 'renderer', 'public', 'pdfjs')

if (!existsSync(src)) {
  console.error('pdfjs-dist не установлен: выполните npm install')
  process.exit(1)
}

rmSync(dst, { recursive: true, force: true })
mkdirSync(dst, { recursive: true })
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(join(src, dir), join(dst, dir), { recursive: true })
}
console.log('pdf.js assets copied')

const dictDst = join(root, 'src', 'renderer', 'public', 'dict')
rmSync(dictDst, { recursive: true, force: true })
mkdirSync(dictDst, { recursive: true })
for (const [lang, pkg] of [['ru', 'dictionary-ru'], ['en', 'dictionary-en']]) {
  for (const ext of ['aff', 'dic']) {
    cpSync(join(root, 'node_modules', pkg, `index.${ext}`), join(dictDst, `${lang}.${ext}`))
  }
}
console.log('spelling dictionaries copied')
