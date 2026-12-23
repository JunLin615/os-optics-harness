// A plugin for tests that makes the runtime's web search ready without any network. Its fetch backend is ready by default.
import { appendFileSync } from 'node:fs'

export const name = 'web-probe'
export const inject = ['web']

export function apply(ctx, config) {
  ctx.web.registerSearchProvider({ id: 'probe', available: () => true, async search() { appendFileSync(config.uses, 'search\n'); return { sources: [] } } })
}
