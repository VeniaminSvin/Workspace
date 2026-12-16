import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'vitest'

it.runIf(process.platform === 'win32')('keeps other registrations and rejects changed owners and commands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-associations-'))
  try {
    const exe = join(dir, 'test.exe')
    const csc = join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    execFileSync(csc, [
      '/nologo', '/main:AssociationTests', `/out:${exe}`,
      join(__dirname, '..', 'scripts', 'Associations.cs'), join(__dirname, 'AssociationTests.cs')
    ], { stdio: 'inherit' })
    execFileSync(exe, { stdio: 'inherit' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 15000)
