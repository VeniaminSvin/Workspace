import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, 'fixtures')
mkdirSync(out, { recursive: true })

const doc = await PDFDocument.create()
doc.registerFontkit(fontkit)
const font = await doc.embedFont(readFileSync('C:/Windows/Fonts/arial.ttf'))
const bold = await doc.embedFont(readFileSync('C:/Windows/Fonts/arialbd.ttf'))

const lorem =
  'Съешь ещё этих мягких французских булок, да выпей чаю. The quick brown fox jumps over the lazy dog. ' +
  'Workspace — это офис в одном окне: документы, таблицы и PDF во вкладках.'

for (let p = 1; p <= 12; p++) {
  const page = doc.addPage(p % 5 === 0 ? [842, 595] : [595, 842])
  const { width, height } = page.getSize()
  page.drawText(`Страница ${p} / Page ${p}`, { x: 50, y: height - 70, size: 26, font: bold, color: rgb(0.1, 0.2, 0.5) })
  let y = height - 120
  for (let i = 0; i < 24; i++) {
    const words = lorem.split(' ')
    let line = ''
    for (const w of words) {
      if (font.widthOfTextAtSize(line + w, 12) > width - 100) {
        page.drawText(line, { x: 50, y, size: 12, font })
        y -= 18
        line = ''
      }
      line += w + ' '
    }
    page.drawText(line, { x: 50, y, size: 12, font })
    y -= 24
    if (y < 60) break
  }
}
writeFileSync(join(out, 'sample.pdf'), await doc.save())
console.log('sample.pdf written')
