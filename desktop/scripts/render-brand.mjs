#!/usr/bin/env node
/**
 * Render the OS Optics brand assets that replace every upstream DeepSeek Harness image.
 *
 *   node desktop/scripts/render-brand.mjs --tree <patched upstream export with node_modules>
 *
 * The source is the product icon named in desktop/product.json (the workbench plugin icon). The output goes to
 * desktop/brand/files/<upstream path>, and desktop/brand/brand.json records the source icon hash and every file.
 * The apply script copies these files over the upstream ones and refuses to run when the icon changed since the
 * last render, so re-run this script after changing the icon. Rendering needs `sharp`, which the upstream
 * workspace already installs (resolved from <tree>/apps/desktop); the committed output is what builds use.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { BRAND_SCHEMA, brandDirectory, readProduct, productIconPath } from './lib/paths.mjs'
import { writeIco } from './lib/ico.mjs'
import { desktopFileDigest, readDesktopFile } from './lib/apply.mjs'

const { values } = parseArgs({ options: { tree: { type: 'string' } } })
if (values.tree === undefined) throw new Error('usage: render-brand.mjs --tree <patched upstream export with node_modules>')
const sharp = createRequire(join(resolve(values.tree), 'apps', 'desktop', 'package.json'))('sharp')

const product = readProduct()
const iconPath = productIconPath(product)
// LF text whatever the checkout's line endings (lib/git.mjs), so the record matches on every host.
const iconSvg = readDesktopFile(iconPath).toString('utf8')
const view = /viewBox="([^"]+)"/.exec(iconSvg)?.[1]
if (view === undefined) throw new Error(`${iconPath}: the icon needs a viewBox`)
const inner = iconSvg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
const background = /<rect[^>]*fill="(#[0-9a-fA-F]{3,8})"/.exec(iconSvg)?.[1] ?? '#1f3b73'
const font = "'Segoe UI', 'Noto Sans', 'DejaVu Sans', Helvetica, Arial, sans-serif"

/** @returns the icon as a nested SVG placed at x/y with the given size. */
const placed = (x, y, size) => `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="${view}" fill="none">${inner}</svg>`
const square = (size, padding = 0) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${placed(padding, padding, size - 2 * padding)}</svg>`
const png = async (svg, width, height, { flatten } = {}) => {
  let image = sharp(Buffer.from(svg), { density: 72 }).resize(width, height)
  if (flatten !== undefined) image = image.flatten({ background: flatten })
  return image.png({ compressionLevel: 9 }).toBuffer()
}
const wordmark = (width, height, iconSize, fontSize, color) => {
  const gap = Math.round(iconSize * 0.3)
  // Estimated advance of the wordmark; it only centres the group, the text itself is drawn by the font.
  const textWidth = Math.round(product.productName.length * fontSize * 0.56)
  const left = Math.round((width - iconSize - gap - textWidth) / 2)
  const top = Math.round((height - iconSize) / 2)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + placed(left, top, iconSize)
    + `<text x="${left + iconSize + gap}" y="${height / 2}" dominant-baseline="central" font-family="${font}" font-size="${fontSize}" font-weight="600" fill="${color}">${product.productName}</text></svg>`
}

const files = new Map()
// Desktop application icons. macOS keeps the system icon grid (824 of 1024 px); Windows and Linux use the full square.
files.set('apps/desktop/resources/icon.svg', Buffer.from(iconSvg))
files.set('apps/desktop/resources/icon-windows.svg', Buffer.from(iconSvg))
files.set('apps/desktop/resources/icon-macos.svg', Buffer.from(square(1024, 100)))
files.set('apps/desktop/resources/icon.png', await png(square(1024), 1024, 1024))
files.set('apps/desktop/resources/icon-windows.png', await png(square(1024), 1024, 1024))
files.set('apps/desktop/resources/icon-macos.png', await png(square(1024, 100), 1024, 1024))
files.set('apps/desktop/resources/tray-windows.ico', writeIco(await Promise.all([16, 20, 24, 32, 40, 48, 64, 256]
  .map(async size => ({ size, png: await png(square(size), size, size) })))))
// Windows installer header (light and dark, 1x and 2x) and the uninstaller sidebar (24-bit, no alpha).
for (const [suffix, scale] of [['', 1], ['-2x', 2]]) {
  files.set(`apps/desktop/installer/assets/brand${suffix}.png`, await png(wordmark(600 * scale, 196 * scale, 72 * scale, 44 * scale, '#0f1115'), 600 * scale, 196 * scale))
  files.set(`apps/desktop/installer/assets/brand-dark${suffix}.png`, await png(wordmark(600 * scale, 196 * scale, 72 * scale, 44 * scale, '#f9fafb'), 600 * scale, 196 * scale))
}
files.set('apps/desktop/installer/assets/uninstaller-sidebar.png', await png(
  `<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314"><rect width="164" height="314" fill="${background}"/>${placed(42, 48, 80)}</svg>`,
  164, 314, { flatten: background }))
// Welcome window wordmark: the renderer draws the text with the system font and follows the colour scheme.
files.set('apps/desktop/renderer/assets/welcome-brand.svg', Buffer.from(
  `<svg width="472" height="40" viewBox="0 0 472 40" fill="none" xmlns="http://www.w3.org/2000/svg">\n`
  + `<style>text { fill: #0f1115; font: 600 28px ${font}; } @media (prefers-color-scheme: dark) { text { fill: #f9fafb; } }</style>\n`
  + `${placed(152, 0, 40)}\n<text x="204" y="20" dominant-baseline="central">${product.productName}</text>\n</svg>\n`))
// Web client icons (served by the desktop Host for the workspace window).
files.set('apps/web/public/favicon.svg', Buffer.from(iconSvg))
files.set('apps/web/public/favicon-dark.svg', Buffer.from(iconSvg))
files.set('apps/web/public/apple-touch-icon.png', await png(square(180), 180, 180))
files.set('apps/web/public/icon-192.png', await png(square(192), 192, 192))
files.set('apps/web/public/icon-512.png', await png(square(512), 512, 512))
files.set('apps/web/public/icon-maskable-512.png', await png(
  `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="${background}"/>${placed(64, 64, 384)}</svg>`,
  512, 512, { flatten: background }))

const root = brandDirectory()
rmSync(join(root, 'files'), { recursive: true, force: true })
const record = []
for (const [path, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
  const target = join(root, 'files', path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes)
  record.push({ path, sha256: createHash('sha256').update(bytes).digest('hex') })
}
writeFileSync(join(root, 'brand.json'), `${JSON.stringify({
  schema: BRAND_SCHEMA,
  schema_version: 1,
  note: `Generated by desktop/scripts/render-brand.mjs from ${product.icon} (relative to desktop/). Do not edit by hand.`,
  source_icon_sha256: desktopFileDigest(iconPath),
  files: record,
}, null, 2)}\n`)
console.log(`rendered ${record.length} brand files into ${root}`)
