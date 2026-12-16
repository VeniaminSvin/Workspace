import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'resources')
mkdirSync(out, { recursive: true })

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3d6cf5"/>
      <stop offset="1" stop-color="#1b3fb5"/>
    </linearGradient>
    <clipPath id="win"><rect x="84" y="120" width="344" height="288" rx="30"/></clipPath>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#bg)"/>
  <rect x="84" y="120" width="344" height="288" rx="30" fill="#ffffff"/>
  <g clip-path="url(#win)">
    <rect x="84" y="120" width="344" height="64" fill="#e6e9f2"/>
    <rect x="84" y="120" width="116" height="64" fill="#2b6cf0"/>
    <rect x="200" y="120" width="114" height="64" fill="#1f9d63"/>
    <rect x="314" y="120" width="114" height="64" fill="#e5483f"/>
    <rect x="84" y="180" width="344" height="6" fill="#ffffff" opacity=".55"/>
  </g>
  <rect x="128" y="226" width="256" height="18" rx="9" fill="#c8d0e4"/>
  <rect x="128" y="266" width="200" height="18" rx="9" fill="#c8d0e4"/>
  <rect x="128" y="306" width="232" height="18" rx="9" fill="#c8d0e4"/>
  <rect x="128" y="346" width="150" height="18" rx="9" fill="#c8d0e4"/>
</svg>`

const png = (size) => sharp(Buffer.from(svg)).resize(size, size).png().toBuffer()

writeFileSync(join(out, 'icon.png'), await png(512))
const sizes = [16, 24, 32, 48, 64, 128, 256]
const ico = await pngToIco(await Promise.all(sizes.map(png)))
writeFileSync(join(out, 'icon.ico'), ico)
writeFileSync(join(out, 'icon.svg'), svg)
console.log('icons written to', out)
