import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

export function writeThirdPartyLicenses(root, destination) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const index = [
    'Third-party license information',
    '',
    'This directory includes notices for installed production dependencies.',
    'Some listed packages may not be included in the compiled application.',
    'Electron and Chromium notices are in LICENSE and LICENSES.chromium.html.',
    ''
  ]

  mkdirSync(destination, { recursive: true })
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev) continue
    const dir = join(root, path)
    if (!existsSync(join(dir, 'package.json'))) continue
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const files = readdirSync(dir).filter((file) => /^(license|licence|copying|notice)(\.|$)/i.test(file))
    const target = join(destination, ...path.split('/'))
    mkdirSync(target, { recursive: true })
    copyFileSync(join(dir, 'package.json'), join(target, 'package.json'))
    if (files.length === 0) {
      files.push(...readdirSync(dir).filter((file) => /^readme(\.|$)/i.test(file)))
    }
    for (const file of files) copyFileSync(join(dir, file), join(target, basename(file)))
    index.push(`${pkg.name}@${pkg.version} — ${pkg.license ?? 'not specified'} — ${path}`)
    if (files.length === 0) index.push('  No separate license or README was found in the installed package.')
  }

  for (const dir of ['standard_fonts', 'wasm', 'iccs', 'cmaps']) {
    const from = join(root, 'node_modules', 'pdfjs-dist', dir)
    if (!existsSync(from)) continue
    for (const name of readdirSync(from).filter((file) => /^(license|licence|copying|notice)([_.-]|$)/i.test(file))) {
      const target = join(destination, 'pdfjs-assets', dir)
      mkdirSync(target, { recursive: true })
      copyFileSync(join(from, name), join(target, name))
    }
  }
  writeFileSync(join(destination, 'INDEX.txt'), `${index.join('\n')}\n`, 'utf8')
}
