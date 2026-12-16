import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packager } from '@electron/packager'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'
import { writeThirdPartyLicenses } from './third-party-licenses.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = process.argv.includes('--dist')
const release = dist ? join(root, 'release', 'dist') : join(root, 'release')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const startPrograms = resolve(root, '..')

if (!existsSync(join(root, 'out', 'main', 'index.js'))) {
  console.error('Сначала выполните сборку: npm run build')
  process.exit(1)
}
if (!existsSync(join(root, 'resources', 'icon.ico'))) {
  console.error('Нет иконки: npm run icon')
  process.exit(1)
}

const [appDir] = await packager({
  dir: root,
  out: release,
  name: 'Workspace',
  platform: 'win32',
  arch: 'x64',
  electronZipDir: process.env.WORKSPACE_ELECTRON_CACHE,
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

const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
execFileSync(csc, [
  '/nologo', '/optimize+', '/target:exe', '/platform:x64',
  `/out:${join(appDir, 'resources', 'WorkspaceAssociations.exe')}`,
  join(root, 'scripts', 'Associations.cs')
], { stdio: 'inherit' })

// Explorer needs real files outside app.asar for DefaultIcon.
for (const ext of ['docx', 'xlsx', 'pdf']) {
  const source = join(root, 'resources', `${ext}.svg`)
  const images = await Promise.all([16, 20, 24, 32, 40, 48, 64, 128, 256].map(
    (size) => sharp(source, { density: 288 }).resize(size, size).png().toBuffer()
  ))
  writeFileSync(join(appDir, 'resources', `${ext}.ico`), await pngToIco(images))
}

copyFileSync(join(root, 'LICENSE'), join(appDir, 'LICENSE-Workspace.txt'))
copyFileSync(join(root, 'LUCIDE-LICENSE.txt'), join(appDir, 'LUCIDE-LICENSE.txt'))
writeThirdPartyLicenses(root, join(appDir, 'third-party-licenses'))

if (dist) {
  const compiler = join(root, 'node_modules', 'innosetup', 'bin', 'ISCC.exe')
  execFileSync(compiler, ['/Q', `/DAppVersion=${version}`, join(root, 'scripts', 'workspace.iss')], { stdio: 'inherit' })
  execFileSync('tar.exe', ['-a', '-cf', `Workspace-${version}-Windows-x64.zip`, 'Workspace-win32-x64'],
    { cwd: release, stdio: 'inherit' })
  console.log('Готово:', release)
  process.exit(0)
}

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
