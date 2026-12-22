/**
 * The mark the workbench draws inside the app (sidebar brand, empty conversation, header, minimized pill, Start view,
 * About) is the glyph of the package's `icon.svg`, the mark the desktop app's icons and generated marks come from.
 *
 * 1.1.0 shipped a new `icon.svg` (#06) while `OsOpticsMark` still drew the earlier lens-on-an-axis mark, so the app
 * showed the new logo on the taskbar and the old one inside. These tests keep the two the same geometry.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OS_OPTICS_MARK_PATHS, OS_OPTICS_MARK_VIEWBOX } from '../../src/client/mark.ts'

const PACKAGE = fileURLToPath(new URL('../../', import.meta.url))
const ICON = readFileSync(join(PACKAGE, 'icon.svg'), 'utf8')
const SOURCES = (function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : /\.(ts|tsx)$/.test(name) ? [path] : []
  })
})(join(PACKAGE, 'src'))

/** The glyph's paths in `icon.svg`: every path drawn in the glyph colour (the tile is a `rect`). */
function iconGlyphPaths(svg: string): string[] {
  return [...svg.matchAll(/<path\b[^>]*\bd="([^"]+)"[^>]*>/g)].map(m => m[1]!)
}

function numbers(s: string): number[] {
  return [...s.matchAll(/-?\d+(?:\.\d+)?/g)].map(m => Number(m[0]))
}

/** The glyph's extent from its absolute commands (M L H V A Z, as the icon uses): arcs are circles about the centre. */
function glyphBox(paths: readonly string[], centre: number): { x0: number; y0: number; x1: number; y1: number } {
  const xs: number[] = []
  const ys: number[] = []
  for (const d of paths) {
    for (const [, cmd, args] of d.matchAll(/([MLHVAZ])([^MLHVAZ]*)/g)) {
      const n = numbers(args!)
      if (cmd === 'M' || cmd === 'L') { xs.push(n[0]!); ys.push(n[1]!) }
      else if (cmd === 'H') xs.push(n[0]!)
      else if (cmd === 'V') ys.push(n[0]!)
      else if (cmd === 'A') {
        const [r, , , , , x, y] = n as [number, number, number, number, number, number, number]
        // Each arc ends on its circle about the icon's centre, so the circle's apex bounds the glyph.
        assert.ok(Math.abs(Math.hypot(x - centre, y - centre) - r) < 0.01, `arc in ${d} is centred on the icon`)
        xs.push(x); ys.push(y, centre - r, centre + r)
      } else assert.ok(cmd === 'Z', `only absolute commands in ${d}`)
    }
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

test('the in-app mark draws exactly the glyph of icon.svg, in its order', () => {
  assert.match(ICON, /viewBox="0 0 100 100"/)
  assert.deepEqual(iconGlyphPaths(ICON), [...OS_OPTICS_MARK_PATHS])
  // In icon.svg the glyph is on the dark tile; the in-app mark leaves the tile out and uses the text colour.
  assert.match(ICON, /<rect\b[^>]*fill="#09090b"/)
})

test('the in-app crop holds the whole glyph and fills its box', () => {
  const [vx, vy, vw, vh] = numbers(OS_OPTICS_MARK_VIEWBOX) as [number, number, number, number]
  assert.equal(vw, vh, 'square, like the slots that draw it')
  assert.equal(vx + vw / 2, 50, 'centred on the icon horizontally')
  assert.equal(vy + vh / 2, 50, 'centred on the icon vertically')
  const box = glyphBox(OS_OPTICS_MARK_PATHS, 50)
  assert.ok(box.x0 >= vx && box.y0 >= vy && box.x1 <= vx + vw && box.y1 <= vy + vh, `glyph ${JSON.stringify(box)} inside ${OS_OPTICS_MARK_VIEWBOX}`)
  // The earlier mark filled about 94% of its box; the crop keeps the new one at the same size in every slot.
  assert.ok((box.y1 - box.y0) / vh > 0.9, 'the glyph fills the height')
  assert.ok((box.x1 - box.x0) / vw > 0.9, 'the glyph fills the width')
})

test('OsOpticsMark draws the shared geometry in currentColor, decorative, with no geometry of its own', () => {
  const workbench = readFileSync(join(PACKAGE, 'src/client/Workbench.tsx'), 'utf8')
  const body = /export function OsOpticsMark\b[\s\S]*?\n}\n/.exec(workbench)?.[0]
  assert.ok(body !== undefined, 'OsOpticsMark is defined in Workbench.tsx')
  assert.match(body, /viewBox=\{OS_OPTICS_MARK_VIEWBOX\}/)
  assert.match(body, /OS_OPTICS_MARK_PATHS\.map\(/)
  assert.match(body, /fill="currentColor"/)
  assert.match(body, /aria-hidden="true"/)
  assert.doesNotMatch(body, /\bd="/, 'no inline path data: the paths come from mark.ts')
  // The brand slots draw the same component.
  assert.match(workbench, /export function OsOpticsBrandMark\b[\s\S]*?<OsOpticsMark size=\{size\} \/>/)
})

test('no plugin source draws an earlier mark or a second copy of the glyph', () => {
  const EARLIER = [
    /M18 3c5 4 7\.5 9 7\.5 15/, // the lens-on-an-axis mark (1.0.0 - 1.1.0)
    /viewBox="0 0 36 36"/, // its box
    /M18 5c4\.4 3\.6/, // the first icon.svg's lens
    /#1f3b73|#8fb4ff/i, // the first icon.svg's tile and axis colours
    /12,4\.5 19\.5,18 4\.5,18/, // the Kit's earlier prism mark
  ]
  const GLYPH = OS_OPTICS_MARK_PATHS.map(d => d.slice(0, 14))
  for (const file of SOURCES) {
    const text = readFileSync(file, 'utf8')
    const name = relative(PACKAGE, file).replaceAll('\\', '/')
    for (const earlier of EARLIER) assert.doesNotMatch(text, earlier, `${name} draws an earlier mark`)
    if (name !== 'src/client/mark.ts') for (const start of GLYPH) assert.ok(!text.includes(start), `${name} copies the glyph instead of importing mark.ts`)
  }
})
