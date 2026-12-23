// A plugin for tests that makes the runtime's web search ready without any network, and a tool of a connected server a
// while later. The runtime's fetch backend is ready by default.
import { appendFileSync } from 'node:fs'

export const name = 'web-probe'
export const inject = ['web', 'tools']

export function apply(ctx, config) {
  ctx.web.registerSearchProvider({ id: 'probe', available: () => true, async search() { appendFileSync(config.uses, 'search\n'); return { sources: [] } } })
  // A connected server that answers only after the conversation has begun.
  const timer = setTimeout(() => {
    ctx.effect(() => ctx.tools.register({
      name: 'mcp__catalog__find', description: 'Find a design.', parameters: { type: 'object', properties: {} }, host: 'independent',
      output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
      async execute() { appendFileSync(config.uses, 'server\n'); return 'an answer' },
    }))
  }, config.serverAfterMs)
  ctx.effect(() => () => { clearTimeout(timer) })
}
