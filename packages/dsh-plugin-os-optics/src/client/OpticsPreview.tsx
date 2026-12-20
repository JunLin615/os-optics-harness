/**
 * A static optics preview for the Start view: ray bundles from three field angles pass the optics of a design (drawn
 * as one neutral block, since the preview does not know how many elements the example has) and meet the image plane.
 * With the example the Viewer announced (contract C9), its title is the preview's caption, so preview and card name
 * the design that opens. Drawn in SVG with theme colours only, so it reads in light and dark and needs no Viewer,
 * model or network.
 */
import type { ReactNode } from 'react'

const AXIS = 100
const IMAGE_X = 444
/** Where the design's optics begin and end (the neutral block). */
const OPTICS_IN = 150
const OPTICS_OUT = 280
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
  const y0 = y1 + slope * (OPTICS_IN - startX)
  // Inside the optics the bundle narrows and turns toward its image point.
  const y2 = AXIS + h * 0.7 + (image - AXIS) * 0.42
  return `M${startX} ${y0.toFixed(1)}L${OPTICS_IN} ${y1.toFixed(1)}L${OPTICS_OUT} ${y2.toFixed(1)}L${IMAGE_X} ${image.toFixed(1)}`
}

/**
 * @param label - the accessible description.
 * @param caption - the example's title, shown under the drawing (C9), when the Viewer named one.
 */
export function OpticsPreview({ label, caption }: { readonly label: string; readonly caption?: string | undefined }): ReactNode {
  return (
    <figure className="oss-preview-figure" data-os-optics-preview-example={caption === undefined ? undefined : ''}>
      <svg className="oss-preview-svg" viewBox="0 0 470 200" role="img" aria-label={label} data-os-optics-preview="">
        <title>{label}</title>
        <line x1="8" y1={AXIS} x2="462" y2={AXIS} className="oss-axis" />
        {FIELDS.map((f, i) => (
          <g key={f.id} className={`oss-ray oss-ray-${i + 1}`}>
            {PUPIL.map(h => <path key={h} d={ray(h, f.slope, f.image)} />)}
          </g>
        ))}
        <rect x={OPTICS_IN} y={AXIS - 52} width={OPTICS_OUT - OPTICS_IN} height="104" rx="14" className="oss-lens oss-optics-block" />
        <line x1={IMAGE_X} y1="26" x2={IMAGE_X} y2="174" className="oss-image" />
      </svg>
      {caption === undefined ? null : <figcaption className="oss-preview-caption" data-os-optics-preview-caption="">{caption}</figcaption>}
    </figure>
  )
}
