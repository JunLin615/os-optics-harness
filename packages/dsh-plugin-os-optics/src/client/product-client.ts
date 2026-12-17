/** The workbench's reading of the plugin Host's product identity (`product-contract.ts`). */
import { parseProductInfo, PRODUCT_INFO_ROUTE, type ProductInfo } from '../product-contract.ts'

/** The product info as the client knows it. */
export type ProductState =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly info: ProductInfo }
  | { readonly state: 'unavailable' }

/**
 * Read the product identity from the plugin Host (a relative URL under the page's own origin and authentication).
 * @param fetcher - `fetch`.
 * @param signal - cancellation.
 * @returns the state.
 */
export async function readProductInfo(fetcher: typeof fetch, signal?: AbortSignal): Promise<ProductState> {
  try {
    const response = await fetcher(PRODUCT_INFO_ROUTE, { method: 'GET', credentials: 'same-origin', cache: 'no-store', signal })
    if (!response.ok) return { state: 'unavailable' }
    const info = parseProductInfo(await response.json())
    return info === undefined ? { state: 'unavailable' } : { state: 'ready', info }
  } catch {
    return { state: 'unavailable' }
  }
}
