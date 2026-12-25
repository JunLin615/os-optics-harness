/**
 * Apply the OS Optics patch series, generated product files and brand assets to an exported upstream tree.
 *
 * Every patch is checked with `git apply --check` before it is applied, and any hunk that does not apply stops the
 * run with the patch name and git's report: the series is never applied partially or with fuzz. The tree must be
 * a plain export (no `.git`); parent repositories are fenced off with GIT_CEILING_DIRECTORIES so `git apply` cannot
 * resolve paths against an enclosing checkout.
 *
 * Line endings never depend on the user's Git settings (lib/git.mjs): git runs with autocrlf off and LF output, the
 * patches are fed as LF bytes, and text brand files are hashed and copied as LF bytes. So a Windows clone with
 * `core.autocrlf=true` applies the same series to the same bytes as CI.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isTextPath, lfBytes, spawnGit } from './git.mjs'
import { brandDirectory, patchesDirectory, productIconPath, readBrand, readProduct } from './paths.mjs'

export const APPLIED_MARKER = '.oso-desktop-applied.json'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/** @returns the patch file names listed in desktop/patches/series, in order. */
export function readSeries(desktop) {
  const directory = patchesDirectory(desktop)
  const names = readFileSync(join(directory, 'series'), 'utf8').split('\n')
    .map(line => line.replace(/#.*$/, '').trim()).filter(line => line !== '')
  if (names.length === 0) throw new Error('desktop/patches/series lists no patches')
  for (const name of names) {
    if (!/^[0-9]{4}-[A-Za-z0-9._-]+\.patch$/.test(name)) throw new Error(`desktop/patches/series: invalid patch name ${name}`)
    if (!existsSync(join(directory, name))) throw new Error(`desktop/patches/series: ${name} is missing`)
  }
  return names
}

/**
 * @param {string} path - A file of desktop/ (patch, brand file, product icon).
 * @returns {Buffer} Its bytes, LF line ends for a text file whatever the checkout converted.
 */
export function readDesktopFile(path) {
  const bytes = readFileSync(path)
  return isTextPath(path) ? lfBytes(bytes) : bytes
}

/** @returns the sha256 of a desktop file as readDesktopFile returns it (line-ending independent for text). */
export function desktopFileDigest(path) {
  return sha256(readDesktopFile(path))
}

function gitApply(tree, args, patch) {
  return spawnGit(['apply', ...args, '-'], {
    cwd: tree, encoding: 'utf8', input: patch,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(resolve(tree)) },
  })
}

/** Error raised when one patch does not apply; carries the patch name for reports and tests. */
export class PatchApplyError extends Error {
  constructor(patch, detail) {
    super(`desktop patch ${patch} does not apply: ${detail.trim()}\n`
      + 'Rebase the series on the pinned tag (desktop/README.md, "Rebasing the series").')
    this.patch = patch
  }
}

/** Apply every patch in order; stops at the first patch that does not apply cleanly. */
export function applySeries(tree, desktop) {
  const applied = []
  for (const name of readSeries(desktop)) {
    const patch = readDesktopFile(join(patchesDirectory(desktop), name))
    const check = gitApply(tree, ['--check', '--verbose'], patch)
    if (check.status !== 0 || check.error !== undefined) throw new PatchApplyError(name, `${check.stderr ?? ''}${check.error?.message ?? ''}`)
    const result = gitApply(tree, ['--whitespace=nowarn'], patch)
    if (result.status !== 0) throw new PatchApplyError(name, result.stderr)
    applied.push({ name, sha256: sha256(patch) })
  }
  return applied
}

const SVG_ELEMENTS = new Set(['rect', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon'])

/**
 * The product icon's shapes. Accepts only flat SVGs made of basic shapes with plain attributes (no event handler, no
 * link, no markup or braces in a value), so nothing generated from it can carry markup or script.
 * @param svg - desktop/product.json's icon.
 * @returns `{ viewBox, shapes: [{ tag, attributes: [[name, value], …] }] }`, in document order.
 */
export function parseOsoMark(svg) {
  const viewBox = /<svg\b[^>]*\bviewBox="([0-9. -]+)"/.exec(svg)?.[1]
  if (viewBox === undefined) throw new Error('product icon: the <svg> element needs a numeric viewBox')
  const inner = svg.replace(/^[\s\S]*?<svg\b[^>]*>/, '').replace(/<\/svg>\s*$/, '').trim()
  const shapes = []
  const rest = inner.replace(/<([a-z]+)\b([^<>]*?)\/>/g, (_, tag, attributes) => {
    if (!SVG_ELEMENTS.has(tag)) throw new Error(`product icon: <${tag}> is not a basic shape`)
    shapes.push({ tag, attributes: [...attributes.matchAll(/([a-zA-Z][a-zA-Z-]*)="([^"<>{}]*)"/g)].map(([, name, value]) => {
      if (/^on/i.test(name) || /href/i.test(name)) throw new Error(`product icon: attribute ${name} is not allowed`)
      return [name, value]
    }) })
    return ''
  })
  if (rest.trim() !== '') throw new Error(`product icon: unsupported content ${JSON.stringify(rest.trim().slice(0, 60))}`)
  return { viewBox, shapes }
}

/**
 * The product icon as a React component for the client (patched FishLogo renders it).
 * @param svg - desktop/product.json's icon (see parseOsoMark).
 * @returns OsoMark.tsx source.
 */
export function osoMarkSource(svg) {
  const { viewBox, shapes } = parseOsoMark(svg)
  const elements = shapes.map(({ tag, attributes }) => `      <${tag} ${attributes.map(([name, value]) =>
    `${name.replace(/-([a-z])/g, (__, letter) => letter.toUpperCase())}=${JSON.stringify(value)}`).join(' ')} />`)
  return '// Generated by the OS Optics desktop apply script from the product icon (desktop/product.json). Do not edit.\n'
    + "import type { IconProps } from './icons/props.ts'\n\n"
    + '/** The OS Optics mark (square; decorative, aria-hidden). */\n'
    + 'export function OsoMark({ size = 24, className }: IconProps) {\n'
    + '  return (\n'
    + `    <svg width={size} height={size} className={className} viewBox=${JSON.stringify(viewBox)} fill="none" aria-hidden="true">\n`
    + `${elements.join('\n')}\n`
    + '    </svg>\n  )\n}\n'
}

/** @returns the mark as one TypeScript constant (viewBox and the shapes with their attribute pairs). */
function osoMarkConstant(svg) {
  const { viewBox, shapes } = parseOsoMark(svg)
  return `export const OSO_MARK: { readonly viewBox: string; readonly shapes: readonly { readonly tag: string; readonly attributes: readonly (readonly [string, string])[] }[] } = ${JSON.stringify({ viewBox, shapes })}\n`
}

/**
 * @returns the generated `apps/desktop/src/oso-mark.ts`: the product icon's shapes, which the startup window draws
 * (patch 21, `oso-startup.ts`) before anything else of the app is loaded.
 */
export function osoDesktopMarkSource(svg) {
  return '// Generated by the OS Optics desktop apply script from the product icon (desktop/product.json). Do not edit.\n'
    + osoMarkConstant(svg)
}

/**
 * @returns the generated `packages/client/web/src/oso-product.ts`: the product name and icon shapes of the boot page
 * the client shows before its plugins load (patch 22, `boot-page.ts`; framework-free, so the mark is DOM data).
 */
export function osoWebProductSource(product, svg) {
  return '// Generated by the OS Optics desktop apply script from desktop/product.json and its icon. Do not edit.\n'
    + `export const OSO_PRODUCT_NAME = ${JSON.stringify(product.productName)}\n`
    + osoMarkConstant(svg)
}

/** @returns the generated `apps/desktop/src/oso-product.ts` (the product values the app's sources import). */
export function osoProductSource(product) {
  return '// Generated by the OS Optics desktop apply script from desktop/product.json. Do not edit.\n'
    + `export const OSO_PRODUCT_DATA = ${JSON.stringify({ productName: product.productName, payloadResource: product.payloadResource })} as const\n`
}

/**
 * @returns the generated `src/client/oso-product.ts` of `packages/client/ui-agent-preset`, `ui-schedule` and `ui-chat`
 * (the product name their copy, patches 12, 28 and 31, uses in place of the runtime's).
 */
export function osoClientProductSource(product) {
  return '// Generated by the OS Optics desktop apply script from desktop/product.json. Do not edit.\n'
    + `export const OSO_PRODUCT_NAME = ${JSON.stringify(product.productName)}\n`
}

/** @returns `text` as a C++ wide string literal (non-ASCII as universal character names). */
function wideLiteral(text) {
  let body = ''
  for (const character of text) {
    const code = character.codePointAt(0)
    if (character === '"' || character === '\\') body += `\\${character}`
    else if (code >= 0x20 && code < 0x7f) body += character
    else body += code > 0xffff ? `\\U${code.toString(16).padStart(8, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  }
  return `L"${body}"`
}

/** @returns the generated `apps/desktop/installer/oso-product.h` (the name the native installer helper shows). */
export function osoInstallerHeader(product) {
  return '// Generated by the OS Optics desktop apply script from desktop/product.json. Do not edit.\n#pragma once\n'
    + `#define OSO_PRODUCT_NAME ${wideLiteral(product.productName)}\n`
    + `#define OSO_PRODUCT_FILE_STEM ${wideLiteral(product.productName.replace(/[^0-9A-Za-z._-]+/g, '-'))}\n`
}

/** Write the files the patched sources read their identity from (single source: desktop/product.json). */
export function writeProductFiles(tree, product, desktop) {
  const app = join(tree, 'apps', 'desktop')
  writeFileSync(join(app, 'oso-product.json'), `${JSON.stringify(product, null, 2)}\n`)
  writeFileSync(join(app, 'src', 'oso-product.ts'), osoProductSource(product))
  writeFileSync(join(app, 'installer', 'oso-product.h'), osoInstallerHeader(product))
  const icon = readDesktopFile(productIconPath(product, desktop)).toString('utf8')
  writeFileSync(join(app, 'src', 'oso-mark.ts'), osoDesktopMarkSource(icon))
  writeFileSync(join(tree, 'packages', 'client', 'ui-primitives', 'src', 'client', 'OsoMark.tsx'), osoMarkSource(icon))
  writeFileSync(join(tree, 'packages', 'client', 'web', 'src', 'oso-product.ts'), osoWebProductSource(product, icon))
  for (const client of ['ui-agent-preset', 'ui-schedule', 'ui-chat']) {
    writeFileSync(join(tree, 'packages', 'client', client, 'src', 'client', 'oso-product.ts'), osoClientProductSource(product))
  }
  const manifestPath = join(tree, 'apps', 'web', 'public', 'manifest.webmanifest')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, name: product.productName, short_name: product.productName }, null, 2)}\n`)
}

/**
 * Copy the rendered brand files over the upstream ones after checking they are current. Text files (the SVGs) are
 * compared and written as LF bytes, so a checkout's line endings change neither the check nor the app.
 */
export function copyBrand(tree, desktop, product) {
  const brand = readBrand(desktop)
  const icon = desktopFileDigest(productIconPath(product, desktop))
  if (icon !== brand.source_icon_sha256) {
    throw new Error(`${product.icon} changed since desktop/brand was rendered; run desktop/scripts/render-brand.mjs`)
  }
  for (const file of brand.files) {
    const bytes = readDesktopFile(join(brandDirectory(desktop), 'files', file.path))
    if (sha256(bytes) !== file.sha256) throw new Error(`desktop/brand/files/${file.path} differs from brand.json`)
    const target = join(tree, file.path)
    if (!existsSync(target)) throw new Error(`brand file ${file.path} replaces nothing in the upstream tree; re-check the brand list`)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
  return brand.files.length
}

/**
 * Apply everything to one exported tree and record what was applied.
 * @returns the applied record written to `<tree>/.oso-desktop-applied.json`.
 */
export function applyDesktop(tree, desktop, pin) {
  if (existsSync(join(tree, '.git'))) throw new Error(`${tree} is a git checkout; apply to a plain export (git archive)`)
  if (existsSync(join(tree, APPLIED_MARKER))) throw new Error(`${tree} already has the OS Optics series applied`)
  const product = readProduct(desktop)
  const patches = applySeries(tree, desktop)
  writeProductFiles(tree, product, desktop)
  const brandFiles = copyBrand(tree, desktop, product)
  const record = { schema: 'os-optics-harness.desktop-applied', tag: pin.tag, commit: pin.commit, patches, brand_files: brandFiles }
  writeFileSync(join(tree, APPLIED_MARKER), `${JSON.stringify(record, null, 2)}\n`)
  return record
}
