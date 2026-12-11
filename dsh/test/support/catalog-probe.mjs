// Test-only, read-only Cordis plugin inserted by catalog-probe*.patch.yml.
//
// When the booted profile reports ready, it records the effective model access of
// the pinned runtime through the runtime's own services, writes one JSON snapshot
// to $OSO_PROBE_OUT and asks the app to exit. It makes no model request and
// registers nothing.
//
// - providers: routes with a registered adapter (ctx.llm.listProviders)
// - configurable: routes Settings -> Models can add, the built-in catalog
//   (ctx.llm.listConfigurableProviders)
// - models: each registered route's listed models with the capacity the runtime
//   resolves for them (ctx.llm.listModels / ctx.llm.resolveModelInfo)
// - tools: tool names in the assembled default system prompt (global view)
// - presets: where the profile composes agent presets (web, desktop), each
//   preset's tool names, assembled in that preset's own scope

import fs from 'node:fs'

export const name = 'os-optics-catalog-probe'
export const inject = ['llm', 'systemPrompt', 'appReady', 'appExit']

export function apply(ctx) {
  const out = process.env.OSO_PROBE_OUT
  ctx.appReady.onReady(async () => {
    try {
      const providers = ctx.llm.listProviders()
      const configurable = ctx.llm.listConfigurableProviders().map((p) => p.id ?? p.provider ?? p)
      const models = {}
      for (const provider of providers) {
        const listed = await ctx.llm.listModels(provider.id)
        models[provider.id] = []
        for (const model of listed) {
          let info
          try {
            info = await ctx.llm.resolveModelInfo(provider.id, model.id)
          } catch (error) {
            info = { error: String(error?.code ?? error?.message ?? error) }
          }
          models[provider.id].push({
            id: model.id,
            name: model.name,
            inputModalities: model.inputModalities ?? null,
            contextWindow: info.context?.contextWindow ?? null,
            defaultMaxTokens: info.defaultMaxTokens ?? null,
            error: info.error,
          })
        }
      }
      const tools = (await ctx.systemPrompt.assemble()).tools.map((tool) => tool.name).sort()
      const presets = {}
      const registry = ctx.get('agentPresets')
      if (registry) {
        for (const preset of await registry.list()) {
          if (preset.broken) { presets[preset.id] = { broken: preset.broken }; continue }
          const lease = await registry.acquireScope(preset.id)
          try {
            presets[preset.id] = { tools: (await ctx.systemPrompt.assemble({ scope: lease.key })).tools.map((tool) => tool.name).sort() }
          } finally {
            await lease[Symbol.asyncDispose]()
          }
        }
      }
      fs.writeFileSync(out, JSON.stringify({ providers, configurable, models, tools, presets }, null, 1))
      ctx.appExit(0)
    } catch (error) {
      fs.writeFileSync(out, JSON.stringify({ error: String(error?.stack ?? error) }))
      ctx.appExit(3)
    }
  })
}
