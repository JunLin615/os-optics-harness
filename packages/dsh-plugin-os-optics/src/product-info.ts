/**
 * Host half of the product identity (`product-contract.ts`): one exact GET route on the runtime's authenticated `/api`
 * channel (`ctx.connection.fetch.register`, as Test connection uses), answered from the Host environment the OS Optics
 * launcher sets. The browser cannot read `OS_OPTICS_VERSION` or the data folder itself.
 *
 * The runtime version is the plugin's own exact `engines.dsh` pin: the runtime refuses to load a plugin whose
 * `engines.dsh` it does not satisfy, and this repository keeps that pin equal to the runtime dependency
 * (`dsh/scripts/check-runtime-pins.mjs`), so a running plugin names the runtime it runs on.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PRODUCT_INFO_PATH, productInfoOf, type ProductInfo } from './product-contract.ts'

interface FetchRoute {
  readonly path: string
  readonly methods: readonly ('GET' | 'HEAD')[]
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

export interface ProductInfoHostContext {
  inject(names: string[], callback: (ctx: {
    connection: { fetch: { register(route: FetchRoute): () => Promise<void> } }
    effect(execute: () => () => void): unknown
  }) => void): unknown
}

/**
 * The plugin's `engines.dsh` pin (the runtime it is admitted on), read from its own package.json.
 * @param manifestUrl - the package.json beside `lib/` (and `src/`).
 * @returns the version, or null when it cannot be read.
 */
export function pinnedRuntimeVersion(manifestUrl: URL = new URL('../package.json', import.meta.url)): string | null {
  try {
    const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8')) as { engines?: { dsh?: unknown } }
    return typeof manifest.engines?.dsh === 'string' ? manifest.engines.dsh : null
  } catch {
    return null
  }
}

/**
 * The OS Optics default workspace folder of a data folder, as the workspace registry stores it (a real path when the
 * folder exists).
 * @param dataDir - the OS Optics data folder.
 * @returns the canonical path.
 */
export function defaultWorkspaceOf(dataDir: string): string {
  const folder = join(resolve(dataDir), 'workspace')
  try {
    return realpathSync.native(folder)
  } catch {
    return folder
  }
}

/**
 * Compute the answer now (the environment is fixed for the Host's lifetime; the folder may appear later).
 * @param env - the Host environment.
 * @returns the product info.
 */
export function currentProductInfo(env: Readonly<Record<string, string | undefined>> = process.env): ProductInfo {
  return productInfoOf(env, pinnedRuntimeVersion(), defaultWorkspaceOf)
}

/**
 * Register the product route while the connection service runs.
 * @param ctx - the plugin's Host context.
 * @param env - the Host environment.
 */
export function installProductInfo(ctx: ProductInfoHostContext, env: Readonly<Record<string, string | undefined>> = process.env): void {
  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: PRODUCT_INFO_PATH,
        methods: ['GET', 'HEAD'],
        requestBody: 'buffered',
        fetch: async () => Response.json(currentProductInfo(env), { status: 200, headers: { 'cache-control': 'no-store' } }),
      })
      return () => { void dispose() }
    })
  })
}
