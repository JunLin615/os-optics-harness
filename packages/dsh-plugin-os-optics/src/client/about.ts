/**
 * What the workbench's About panel says (framework-free, so it runs under `node --test`).
 *
 * - By default: the OS Optics product version as the plugin Host reports it (the launcher's `OS_OPTICS_VERSION`,
 *   pre-release suffix included, never made up: "Development build" when the Host was not started by the launcher,
 *   "Not known" while it cannot be read) and the visible Viewer's status, with the refusal's sentence when the Viewer
 *   was refused.
 * - Under "Technical details" (collapsed until opened): the plugin version, the Kit version and the Viewer instance
 *   from the endpoint descriptor.
 *
 * The panel names OS Optics only: neither the runtime the plugin runs on nor that runtime's version appears in it,
 * collapsed or expanded (the runtime's licence and notices ship with the app). The Copy diagnostics text is
 * `diagnostics.ts`'s.
 */
import type { ProductState } from './product-client.ts'
import { refusalTextKey, type WorkbenchDict } from './locales.ts'
import type { ViewerState } from './viewer-pool.ts'

/** One labelled fact; `key` is its `data-os-optics-about-fact` value. */
export interface AboutFact {
  readonly key: 'product-version' | 'viewer-status' | 'plugin-version' | 'kit-version' | 'viewer-instance'
  readonly label: keyof WorkbenchDict
  readonly value: string
}

export interface AboutView {
  /** Shown when About opens. */
  readonly main: readonly AboutFact[]
  /** The refused Viewer's sentence (a dictionary key), shown under the status. */
  readonly viewerNote: keyof WorkbenchDict | undefined
  /** Inside the collapsed "Technical details". */
  readonly technical: readonly AboutFact[]
}

export interface AboutInput {
  /** The product identity from the plugin Host (`registerBrand`); undefined when the brand is not wired. */
  readonly product: ProductState | undefined
  readonly pluginVersion: string
  readonly viewerState: ViewerState
  readonly refusal: string | undefined
  readonly viewerInstance: string | undefined
  readonly kitVersion: string | undefined
}

/**
 * The About panel's facts.
 * @param input - what the workbench knows now.
 * @param t - the workbench dictionary.
 * @returns the default facts, the Viewer note and the technical details.
 */
export function aboutView(input: AboutInput, t: (key: keyof WorkbenchDict) => string): AboutView {
  const unknown = t('about.unknown')
  const info = input.product?.state === 'ready' ? input.product.info : undefined
  const productVersion = info === undefined ? unknown : info.version ?? t('about.developmentBuild')
  return {
    main: [
      { key: 'product-version', label: 'about.productVersion', value: productVersion },
      { key: 'viewer-status', label: 'about.viewerStatus', value: t(`viewer.state.${input.viewerState}`) },
    ],
    viewerNote: input.viewerState === 'refused' ? refusalTextKey(input.refusal) : undefined,
    technical: [
      { key: 'plugin-version', label: 'about.pluginVersion', value: input.pluginVersion },
      { key: 'kit-version', label: 'about.kitVersion', value: input.kitVersion ?? unknown },
      { key: 'viewer-instance', label: 'about.viewerInstance', value: input.viewerInstance ?? unknown },
    ],
  }
}
