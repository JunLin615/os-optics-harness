/**
 * The OS Optics mark (#06) as the workbench draws it inside the app: the glyph of `icon.svg` in `currentColor`.
 *
 * `icon.svg` is the one source of the mark: the desktop app generates its icons and in-app marks from it, and the
 * package's `icon` points at it. The app icon puts the glyph on a dark rounded tile; inside the UI the tile is left out
 * and the glyph takes the colour of the text around it (the header's label colour, the Start view's accent).
 * `test/unit/mark.test.ts` checks these paths against `icon.svg`, so the two cannot drift apart again.
 */

/** The glyph's paths, in `icon.svg`'s 100 x 100 coordinates and in its order (two arcs, then the two bars). */
export const OS_OPTICS_MARK_PATHS = [
  'M76.570 39.150A28.7 28.7 0 0 0 23.430 39.150L30.403 39.150A22.4 22.4 0 0 1 69.597 39.150Z',
  'M23.430 60.850A28.7 28.7 0 0 0 76.570 60.850L69.597 60.850A22.4 22.4 0 0 1 30.403 60.850Z',
  'M22 43.175H58.4V48.425H22Z',
  'M41.6 51.575H78V56.825H41.6Z',
] as const

/**
 * The square the UI draws: the glyph spans x 22-78 and y 21.3-78.7 of the icon, so a 60-unit square centred on the
 * icon holds it with a small margin and the mark fills its box about as fully as the earlier mark did. Without the
 * crop the glyph would sit at about half the size the sidebar, header, Start view and About title give it.
 */
export const OS_OPTICS_MARK_VIEWBOX = '20 20 60 60'
