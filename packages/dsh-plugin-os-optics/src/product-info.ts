/**
 * Host half of the product identity (`product-contract.ts`): one exact GET route on the runtime's authenticated `/api`
 * channel (`ctx.connection.fetch.register`, as Test connection uses), answered from the Host environment the OS Optics
 * launcher sets. The browser cannot read `OS_OPTICS_VERSION` or the data folder itself.
 */
import { realpathSync } from 'node:fs'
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
  return productInfoOf(env, defaultWorkspaceOf)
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
