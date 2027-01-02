/**
 * Progress updates (src/progress-updates.ts): which agents get the continuation sentence, and how the section behaves
 * in the pinned runtime's real system-prompt service beside the runtime's own guidance (registration, order,
 * rendering, disposal).
 */
import { afterEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import * as RuntimeProgressUpdates from '@deepseek-ai/dsh-progress-updates'
import {
  CONTINUE_TEXT, ORDER, PRESETS, SECTION, TEXT, UPSTREAM_ORDER, UPSTREAM_SECTION, UPSTREAM_TEXT, installProgressUpdates, progressText,
  type ProgressHostContext,
} from '../../src/progress-updates.ts'
// @ts-expect-error -- plain ESM fixture without declarations
import { CONTINUE_SENTENCE, PROGRESS_SENTENCE, WORKSPACE_MARKER, classify, systemFacts } from '../fixtures/mock-model/server.mjs'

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

  test('the lead and standard agents get the continuation sentence', () => {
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

  test('the text is the continuation sentence alone; the guidance it follows is the runtime\'s', () => {
    assert.equal(TEXT, CONTINUE_TEXT)
    assert.ok(!TEXT.includes(PROGRESS_SENTENCE))
    assert.ok(UPSTREAM_TEXT.startsWith(PROGRESS_SENTENCE), 'the mock model counts the runtime\'s sentence')
    assert.notEqual(SECTION, UPSTREAM_SECTION, 'a section of its own, so the runtime\'s scoped row never replaces it')
    assert.equal(ORDER, UPSTREAM_ORDER + 1)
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

  /** The runtime's own row in a preset scope, as `standard` mounts it. */
  async function presetScope(ctx: Context, name: string) {
    let scope!: ReturnType<typeof createScope>
    await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner as any, { name }) }, { inject: ['systemPrompt'] }))
    await (scope.ctx as any).plugin(RuntimeProgressUpdates)
    return scope
  }

  test('after the runtime\'s guidance in its preset scope, one section for a lead agent only', async () => {
    const presets = new Map<unknown, string>()
    const { ctx, prompt } = await mount(presets)
    const lead = await presetScope(ctx, 'lead-preset')
    const staff = {}
    presets.set(lead.ctx, 'os-optics-lead').set(staff, 'os-optics-staff')
    const assemble = (agentCtx: unknown, scope?: unknown) => prompt.assemble({ agent: { ctx: agentCtx }, ...scope === undefined ? {} : { scope } })
    const before = await assemble(staff)
    await install(ctx)

    const assembly = await assemble(lead.ctx, scopeOf(lead.ctx as any))
    assert.deepEqual(assembly.sections.filter((s: { name: string }) => s.name === SECTION), [{ name: SECTION, order: ORDER, text: TEXT }])
    const upstream = assembly.sections.filter((s: { name: string }) => s.name === UPSTREAM_SECTION)
    assert.deepEqual(upstream.map((s: { order: number; text: string }) => [s.order, s.text]), [[UPSTREAM_ORDER, UPSTREAM_TEXT]], 'the runtime\'s text as pinned')
    const names = assembly.sections.map((s: { name: string }) => s.name)
    const persona = names.indexOf('deployment:persona-prefix')
    assert.deepEqual([names.indexOf(UPSTREAM_SECTION), names.indexOf(SECTION)], [persona + 1, persona + 2], names.join(', '))
    assert.ok(ORDER < prompt.getSectionOrder('PLAN_POLICY'))
    const rendered = renderPrompt(assembly)
    assert.equal(rendered.split(UPSTREAM_TEXT).length - 1, 1)
    assert.equal(rendered.split(CONTINUE_TEXT).length - 1, 1)
    assert.ok(rendered.indexOf(UPSTREAM_TEXT) < rendered.indexOf(CONTINUE_TEXT))

    // Empty text is dropped: the staff agent's rendered prompt is what it was without the plugin.
    const forStaff = renderPrompt(await assemble(staff))
    assert.ok(!forStaff.includes(PROGRESS_SENTENCE) && !forStaff.includes(CONTINUE_TEXT))
    assert.equal(forStaff, renderPrompt(before))
  })

  test('an agent outside the presets that mount the runtime\'s row reads neither sentence', async () => {
    const presets = new Map<unknown, string>()
    const { ctx, prompt } = await mount(presets)
    await install(ctx)
    const commander = {}
    presets.set(commander, 'os-optics-commander')
    const rendered = renderPrompt(await prompt.assemble({ agent: { ctx: commander } }))
    assert.ok(!rendered.includes(PROGRESS_SENTENCE) && !rendered.includes(CONTINUE_TEXT))
  })

  test('a lead without the runtime row in its scope gets no standalone continuation', async () => {
    const presets = new Map<unknown, string>()
    const { ctx, prompt } = await mount(presets)
    await presetScope(ctx, 'another-preset')
    const lead = {}
    presets.set(lead, 'os-optics-lead')
    await install(ctx)
    const assembly = await prompt.assemble({ agent: { ctx: lead } })
    assert.ok(!renderPrompt(assembly).includes(CONTINUE_TEXT))
    assert.ok(!assembly.sections.some((s: { name: string }) => s.name === SECTION))
  })

  test('disposing the plugin withdraws the section', async () => {
    const presets = new Map<unknown, string>()
    const { ctx, prompt } = await mount(presets)
    const lead = {}
    presets.set(lead, 'os-optics-lead')
    await ctx.plugin(RuntimeProgressUpdates)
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
      { role: 'system', content: `You are an agent powered by the m model.\n\n${UPSTREAM_TEXT}\n\n${TEXT}` },
      { role: 'user', content: `${WORKSPACE_MARKER}\n[os-optics-mock:progress-update] hello` },
    ] })
    assert.equal(facts.progressCount, 1)
    assert.equal(facts.continueCount, 1)
    assert.ok(facts.personaAt >= 0 && facts.personaAt < facts.progressAt && facts.progressAt < facts.continueAt)
    assert.ok(CONTINUE_TEXT.startsWith(CONTINUE_SENTENCE))
    assert.equal(facts.systemMessages, 1)
    assert.equal(facts.workspaceInstructions, 1)
    assert.match(facts.brief, /progress-update/)
  })
})
