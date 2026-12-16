/**
 * A static optics preview for the Start view: a three-lens (Cooke-triplet-like) imaging layout with ray bundles from
 * three field angles converging on the image plane. Drawn in SVG with theme colours only, so it reads in light and
 * dark and needs no Viewer, model or network.
 */
import type { ReactNode } from 'react'

const AXIS = 100
const IMAGE_X = 444
const LENS1 = 150
const LENS2 = 214
const LENS3 = 278
const PUPIL = [-30, -15, 0, 15, 30] as const
/** Per field: incoming slope (rise per unit x, SVG y grows downward) and image height. */
const FIELDS = [
  { id: 'f0', slope: 0, image: AXIS },
  { id: 'f1', slope: 0.12, image: AXIS - 34 },
  { id: 'f2', slope: 0.22, image: AXIS - 60 },
] as const

function ray(h: number, slope: number, image: number): string {
  const startX = 18
  const y1 = AXIS + h
  const y0 = y1 + slope * (LENS1 - startX)
  // Through the group the bundle narrows and shifts toward its image point.
  const toward = (image - AXIS)
  const y2 = AXIS + h * 0.8 + toward * 0.22
  const y3 = AXIS + h * 0.7 + toward * 0.42
  return `M${startX} ${y0.toFixed(1)}L${LENS1} ${y1.toFixed(1)}L${LENS2} ${y2.toFixed(1)}L${LENS3} ${y3.toFixed(1)}L${IMAGE_X} ${image.toFixed(1)}`
}

/** Biconvex (`bulge` > 0) or biconcave (`bulge` < 0) element outline centred on `x`. */
function lens(x: number, half: number, edge: number, bulge: number): string {
  const top = AXIS - half
  const bottom = AXIS + half
  const l = x - edge
  const r = x + edge
  return `M${l} ${top}L${r} ${top}Q${r + bulge * 2} ${AXIS} ${r} ${bottom}L${l} ${bottom}Q${l - bulge * 2} ${AXIS} ${l} ${top}Z`
}

export function OpticsPreview({ label }: { readonly label: string }): ReactNode {
  return (
    <svg className="oss-preview-svg" viewBox="0 0 470 200" role="img" aria-label={label} data-os-optics-preview="">
      <title>{label}</title>
      <line x1="8" y1={AXIS} x2="462" y2={AXIS} className="oss-axis" />
      {FIELDS.map((f, i) => (
        <g key={f.id} className={`oss-ray oss-ray-${i + 1}`}>
          {PUPIL.map(h => <path key={h} d={ray(h, f.slope, f.image)} />)}
        </g>
      ))}
      <path d={lens(LENS1, 44, 4, 9)} className="oss-lens" />
      <path d={lens(LENS2, 34, 5, -6)} className="oss-lens" />
      <path d={lens(LENS3, 40, 4, 8)} className="oss-lens" />
      <line x1="246" y1={AXIS - 46} x2="246" y2={AXIS - 30} className="oss-stop" />
      <line x1="246" y1={AXIS + 30} x2="246" y2={AXIS + 46} className="oss-stop" />
      <line x1={IMAGE_X} y1="26" x2={IMAGE_X} y2="174" className="oss-image" />
    </svg>
  )
}
