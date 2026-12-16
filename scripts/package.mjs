import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packager } from '@electron/packager'
import { writeThirdPartyLicenses } from './third-party-licenses.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const release = join(root, 'release')
const startPrograms = resolve(root, '..')

if (!existsSync(join(root, 'out', 'main', 'index.js'))) {
  console.error('Сначала выполните сборку: npm run build')
  process.exit(1)
}
if (!existsSync(join(root, 'resources', 'icon.ico'))) {
  console.error('Нет иконки: npm run icon')
  process.exit(1)
}

rmSync(release, { recursive: true, force: true })

const [appDir] = await packager({
  dir: root,
  out: release,
  name: 'Workspace',
  platform: 'win32',
  arch: 'x64',
  icon: join(root, 'resources', 'icon.ico'),
  asar: true,
  overwrite: true,
  prune: false,
  ignore: [
    /^\/(src|tests|scripts|node_modules|release|\.vscode|\.git)(\/|$)/,
    /^\/(tsconfig\.json|electron\.vite\.config\.ts|package-lock\.json)$/,
    /\.map$/
  ],
  win32metadata: {
    CompanyName: 'Workspace',
    FileDescription: 'Workspace — Word, Excel, PDF',
    ProductName: 'Workspace',
    InternalName: 'Workspace',
    OriginalFilename: 'Workspace.exe'
  }
})

const exe = join(appDir, 'Workspace.exe')
const lnk = join(startPrograms, 'Workspace.lnk')

copyFileSync(join(root, 'LICENSE'), join(appDir, 'LICENSE-Workspace.txt'))
copyFileSync(join(root, 'LUCIDE-LICENSE.txt'), join(appDir, 'LUCIDE-LICENSE.txt'))
writeThirdPartyLicenses(root, join(appDir, 'third-party-licenses'))

const script = [
  '$ws = New-Object -ComObject WScript.Shell',
  '$l = $ws.CreateShortcut($env:WS_LNK)',
  '$l.TargetPath = $env:WS_EXE',
  '$l.WorkingDirectory = $env:WS_DIR',
  '$l.IconLocation = $env:WS_EXE + ",0"',
  '$l.Description = "Workspace"',
  '$l.Save()'
].join('; ')

execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
  env: { ...process.env, WS_LNK: lnk, WS_EXE: exe, WS_DIR: appDir },
  stdio: 'inherit'
})

console.log('Готово:', exe)
console.log('Ярлык:', lnk)
