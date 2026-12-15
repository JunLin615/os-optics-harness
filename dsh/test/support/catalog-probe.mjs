// Test-only, read-only Cordis plugin inserted by catalog-probe*.patch.yml.
//
// When the booted profile reports ready, it records the effective model access of
// the pinned runtime through the runtime's own services, writes one JSON snapshot
// to $OSO_PROBE_OUT and asks the app to exit. It makes no model request.
//
// - providers: routes with a registered adapter (ctx.llm.listProviders)
// - configurable: routes Settings -> Models can add, the built-in catalog
//   (ctx.llm.listConfigurableProviders)
// - models: each registered route's listed models with the capacity the runtime
//   resolves for them (ctx.llm.listModels / ctx.llm.resolveModelInfo)
// - agent: what an Agent created on the default preset and the default model
//   selection is offered: its tool names, its route, and whether the `web`
//   service can authenticate fetch and search for that route
// - tools: that Agent's tool names (the list a model request declares)
// - presets: where the profile composes agent presets (web, desktop), the same
//   record for an Agent created on each preset
//
// Tools are read per Agent because the runtime offers some only to some Agents
// (observed on @deepseek-ai/dsh 0.3.0-rc.2: web_search/web_fetch only while the
// Agent's route has a ready Web backend, team_task_* only in Team mode), so a
// scope-level assembly no longer shows what a model sees. Each probe Agent lives
// in a throwaway Session of the test home and is disposed before the snapshot.

import fs from 'node:fs'
import { randomUUID } from 'node:crypto'

/**
 * Create an Agent the way a new Session does (optionally on a preset), read what
 * it is offered, and dispose it.
 * @returns tools (sorted names), route (the Agent's provider or null) and web
 *   (fetch/search readiness for that route, or null without a `web` service).
 */
async function agentRecord(ctx, preset) {
  const agents = ctx.get('agents')
  const presets = ctx.get('agentPresets')
  const selection = ctx.get('agentDefaultModel')?.currentSelection()
  // As the session controller creates a Session: the preset (or the configured default) is mounted on the
  // Agent's context before the Agent is published, so `agent/created` listeners see the composed Agent.
  const wanted = preset ?? presets?.defaultId
  const resolved = wanted === undefined ? undefined : (await presets.resolve(wanted)).id
  const handle = await agents.create({
    sessionId: `oso-probe-${randomUUID()}`,
    meta: { cwd: process.cwd(), ...(resolved === undefined ? {} : { agentPreset: resolved }) },
    agentOptions: { ...(selection ?? {}) },
    ...(resolved === undefined ? {} : { setup: async (agentCtx) => { await presets.mount(agentCtx, resolved) } }),
  })
  try {
    const { agent } = handle
    await agent.whenIdle()
    const assembly = await ctx.systemPrompt.assemble({ agent, session: agent.session, scope: agent })
    const route = agent.model.current()?.provider ?? null
    const web = ctx.get('web')
    return {
      preset: presets?.composedPreset(agent.ctx) ?? null,
      tools: assembly.tools.map((tool) => tool.name).sort(),
      route,
      web: web === undefined ? null : { fetch: await web.fetchReady(route ?? undefined), search: await web.searchReady(route ?? undefined) },
    }
  } finally {
    await handle.dispose()
  }
}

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
      const agent = await agentRecord(ctx)
      const presets = {}
      const registry = ctx.get('agentPresets')
      if (registry) {
        for (const preset of await registry.list()) {
          if (preset.broken) { presets[preset.id] = { broken: preset.broken }; continue }
          presets[preset.id] = await agentRecord(ctx, preset.id)
        }
      }
      fs.writeFileSync(out, JSON.stringify({ providers, configurable, models, agent, tools: agent.tools, presets }, null, 1))
      ctx.appExit(0)
    } catch (error) {
      fs.writeFileSync(out, JSON.stringify({ error: String(error?.stack ?? error) }))
      ctx.appExit(3)
    }
  })
}
