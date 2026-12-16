/**
 * Product identity the plugin Host tells the workbench: the OS Optics product version (the launcher's
 * `OS_OPTICS_VERSION`), the DeepSeek Harness runtime it is built on, and the OS Optics default workspace folder
 * (`<OS_OPTICS_DATA>/workspace`, the folder the launcher registers). Browser-safe: no Node imports.
 *
 * The Host serves it on one exact GET route of the runtime's authenticated `/api` channel (`product-info.ts`); the
 * browser reads it with a relative URL under the page's own origin and authentication, as Test connection does.
 */

export const PRODUCT_INFO_PATH = '/api/os-optics.product'
/** Browser-relative form of {@link PRODUCT_INFO_PATH} (the page's base resolves it, in a browser and in Desktop). */
export const PRODUCT_INFO_ROUTE = PRODUCT_INFO_PATH.slice(1)
export const PRODUCT_INFO_SCHEMA = 'os-optics.product'

/** The product name. It is a brand, never translated. */
export const PRODUCT_NAME = 'OS Optics'
/** The runtime the product is built on, as the product names it. */
export const RUNTIME_NAME = 'DeepSeek Harness'

export interface ProductInfo {
  readonly schema: typeof PRODUCT_INFO_SCHEMA
  readonly v: 1
  readonly name: typeof PRODUCT_NAME
  /** The OS Optics product version, or null when the Host was not started by the OS Optics launcher. */
  readonly version: string | null
  readonly runtime: { readonly name: typeof RUNTIME_NAME; readonly version: string | null }
  /** Canonical path of the OS Optics default workspace folder, or null when the data folder is not known. */
  readonly defaultWorkspace: string | null
}

const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,64})?(?:\+[0-9A-Za-z.-]{1,64})?$/
const MAX_PATH = 4096

/**
 * A version string as the product shows it, or null for anything that is not a plain semantic version.
 * @param value - candidate.
 * @returns the version, or null.
 */
export function productVersion(value: unknown): string | null {
  return typeof value === 'string' && VERSION.test(value) ? value : null
}

function pathOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && value.length <= MAX_PATH && !value.includes('\0') ? value : null
}

/**
 * Validate the Host's answer.
 * @param body - parsed JSON.
 * @returns the product info, or undefined for anything else.
 */
export function parseProductInfo(body: unknown): ProductInfo | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const v = body as Record<string, unknown>
  if (v.schema !== PRODUCT_INFO_SCHEMA || v.v !== 1 || v.name !== PRODUCT_NAME) return undefined
  const runtime = v.runtime as Record<string, unknown> | null | undefined
  if (runtime === null || typeof runtime !== 'object' || runtime.name !== RUNTIME_NAME) return undefined
  return {
    schema: PRODUCT_INFO_SCHEMA,
    v: 1,
    name: PRODUCT_NAME,
    version: productVersion(v.version),
    runtime: { name: RUNTIME_NAME, version: productVersion(runtime.version) },
    defaultWorkspace: pathOrNull(v.defaultWorkspace),
  }
}

/**
 * Build the Host's answer from the Host environment and the runtime version.
 * @param env - the Host environment (`OS_OPTICS_VERSION`; `OS_OPTICS_DATA` or `OS_OPTICS_DATA_DIR`).
 * @param runtimeVersion - the DeepSeek Harness version the plugin runs on.
 * @param canonical - canonicalizes the default workspace path (the workspace registry stores real paths).
 * @returns the answer.
 */
export function productInfoOf(
  env: Readonly<Record<string, string | undefined>>,
  runtimeVersion: string | null,
  canonical: (dataDir: string) => string | null,
): ProductInfo {
  const data = pathOrNull(env.OS_OPTICS_DATA) ?? pathOrNull(env.OS_OPTICS_DATA_DIR)
  return {
    schema: PRODUCT_INFO_SCHEMA,
    v: 1,
    name: PRODUCT_NAME,
    version: productVersion(env.OS_OPTICS_VERSION),
    runtime: { name: RUNTIME_NAME, version: productVersion(runtimeVersion) },
    defaultWorkspace: data === null ? null : pathOrNull(canonical(data)),
  }
}
