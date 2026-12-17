/**
 * Progress updates (src/progress-updates.ts): which agents get the guidance, and how the section behaves in the
 * pinned runtime's real system-prompt service (registration, order, rendering, a same-named scoped row, disposal).
 */
import { afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import {
  CONTINUE_TEXT, ORDER, PRESETS, SECTION, TEXT, UPSTREAM_TEXT, installProgressUpdates, progressText,
  type ProgressHostContext,
} from '../../src/progress-updates.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { PROGRESS_SENTENCE, WORKSPACE_MARKER, classify, systemFacts } from '../fixtures/mock-model/server.mjs'

/** A preset registry stand-in: the composed preset of each agent context. */
function registry(map: Map<unknown, string>) {
  return { composedPreset: (ctx: unknown) => map.get(ctx) }
}

describe('progressText', () => {
  const presets = new Map<unknown, string>()
  const agentOf = (preset: string | undefined) => {
    const ctx = {}
    if (preset !== undefined) presets.set(ctx, preset)
    return { agent: { ctx } }
  }

  test('the lead and standard agents get the guidance', () => {
    for (const preset of ['os-optics-lead', 'standard']) assert.equal(progressText(agentOf(preset), registry(presets)), TEXT)
  })

  test('team roles, other presets and unknown agents get nothing', () => {
    for (const preset of ['os-optics-staff', 'os-optics-commander', 'os-optics-secretary', 'chat', 'cordis', 'ptc',
      'minimal', 'my-own-preset', undefined]) {
      assert.equal(progressText(agentOf(preset), registry(presets)), '', String(preset))
    }
    assert.equal(progressText({}, registry(presets)), '', 'no agent (a registry-only assembly)')
    assert.equal(progressText(undefined, registry(presets)), '')
    assert.equal(progressText(agentOf('os-optics-lead'), undefined), '', 'no preset registry')
  })

  test('a failing registry gives no guidance instead of breaking the prompt', () => {
    const throwing = { composedPreset: () => { throw new Error('registry gone') } }
    assert.equal(progressText(agentOf('standard'), throwing), '')
  })

  test('the text is the upstream guidance followed by the continuation sentence', () => {
    assert.equal(TEXT, `${UPSTREAM_TEXT} ${CONTINUE_TEXT}`)
    assert.ok(UPSTREAM_TEXT.startsWith(PROGRESS_SENTENCE), 'the mock model counts the same sentence')
    assert.deepEqual([...PRESETS].sort(), ['os-optics-lead', 'standard'])
  })
})

describe('in the pinned system-prompt service', () => {
  const contexts: Context[] = []
  afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

  async function mount(presets: Map<unknown, string>) {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, {})
    ctx.provide('agentPresets')
    ;(ctx as any).set('agentPresets', registry(presets))
    const prompt = (ctx as any).systemPrompt
    return { ctx, prompt }
  }
  /** Mount the backport the way the plugin's Host does, as a plugin of its own. */
  async function install(ctx: Context) {
    return await ctx.plugin({ name: 'progress-updates-backport', apply: (inner: Context) => { installProgressUpdates(inner as unknown as ProgressHostContext) } })
  }

  test('one section, right after the persona prefix, for a lead agent only', async () => {
    const presets = new Map<unknown, string>()
    const { ctx, prompt } = await mount(presets)
    const lead = {}
    const staff = {}
    presets.set(lead, 'os-optics-lead').set(staff, 'os-optics-staff')
    const before = await prompt.assemble({ agent: { ctx: lead } })
    await install(ctx)

    const assembly = await prompt.assemble({ agent: { ctx: lead } })
    const sections = assembly.sections.filter((s: { name: string }) => s.name === SECTION)
    assert.deepEqual(sections, [{ name: SECTION, order: ORDER, text: TEXT }])
    const names = assembly.sections.map((s: { name: string }) => s.name)
    assert.equal(names.indexOf(SECTION), names.indexOf('deployment:persona-prefix') + 1, names.join(', '))
    assert.ok(prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') < ORDER && ORDER < prompt.getSectionOrder('PLAN_POLICY'))
    const rendered = renderPrompt(assembly)
    assert.equal(rendered.split(UPSTREAM_TEXT).length - 1, 1)

    // Empty text is dropped: the staff agent's rendered prompt is what it was without the backport.
    const forStaff = renderPrompt(await prompt.assemble({ agent: { ctx: staff } }))
    assert.ok(!forStaff.includes(PROGRESS_SENTENCE))
    assert.equal(forStaff, renderPrompt(before))
  })

  test('a same-named row in an agent or preset scope wins, so the guidance is never sent twice', async () => {
    const presets = new Map<unknown, string>()
    const { ctx, prompt } = await mount(presets)
    await install(ctx)
    let scope!: ReturnType<typeof createScope>
    await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner as any, { name: 'standard-preset' }) }, { inject: ['systemPrompt'] }))
    const upstreamRow = 'Upstream row in the preset scope.'
    ;(scope.ctx as any).systemPrompt.section({ name: SECTION, order: ORDER, text: upstreamRow })
    const agent = { ctx: scope.ctx }
    presets.set(scope.ctx, 'standard')
    const assembly = await prompt.assemble({ agent, scope: scopeOf(scope.ctx as any) })
    assert.deepEqual(assembly.sections.filter((s: { name: string }) => s.name === SECTION).map((s: { text: string }) => s.text), [upstreamRow])
    assert.ok(!renderPrompt(assembly).includes(PROGRESS_SENTENCE))
  })

  test('disposing the plugin withdraws the section', async () => {
    const presets = new Map<unknown, string>()
    const { ctx, prompt } = await mount(presets)
    const lead = {}
    presets.set(lead, 'os-optics-lead')
    const initial = (await prompt.assemble({ agent: { ctx: lead } })).sections
    const fork = await install(ctx)
    assert.ok((await prompt.assemble({ agent: { ctx: lead } })).sections.some((s: { name: string }) => s.name === SECTION))
    await fork.dispose()
    assert.deepEqual((await prompt.assemble({ agent: { ctx: lead } })).sections, initial)
  })
})

describe('mock model progress scenarios', () => {
  const brief = (name: string) => ({ role: 'user', content: `[os-optics-mock:${name}] brief` })

  test('progress-update writes the update in the same reply as its tool call', () => {
    const c = classify({ messages: [brief('progress-update')] })
    assert.equal(c.classification, 'tool-call')
    assert.match(c.update, /PROGRESS-UPDATE/)
    const done = classify({ messages: [brief('progress-update'), { role: 'assistant', content: c.update }, { role: 'tool', content: 'ok' }] })
    assert.equal(done.classification, 'final')
  })

  test('progress-split sends the update alone first, the tool call only in a later reply', () => {
    const first = classify({ messages: [brief('progress-split')] })
    assert.equal(first.classification, 'final')
    assert.match(first.text, /PROGRESS-UPDATE/)
    const later = classify({ messages: [brief('progress-split'), { role: 'assistant', content: first.text }, { role: 'user', content: 'go on' }] })
    assert.equal(later.classification, 'tool-call')
    assert.equal(later.update, undefined)
  })

  test('systemFacts counts the guidance and the workspace marker', () => {
    const facts = systemFacts({ messages: [
      { role: 'system', content: `You are an agent powered by the m model.\n\n${TEXT}` },
      { role: 'user', content: `${WORKSPACE_MARKER}\n[os-optics-mock:progress-update] hello` },
    ] })
    assert.equal(facts.progressCount, 1)
    assert.ok(facts.personaAt >= 0 && facts.personaAt < facts.progressAt)
    assert.equal(facts.systemMessages, 1)
    assert.equal(facts.workspaceInstructions, 1)
    assert.match(facts.brief, /progress-update/)
  })
})
