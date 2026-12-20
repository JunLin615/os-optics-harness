/**
 * After an undo, kept continued conversations whose model is on a route the undo removed (NEW-2 of the wave-3
 * verification: the next message failed with the runtime's "no adapter registered" and the chat box showed "Select
 * model"). The plugin Host records each one, once, and the result panel asks the user to choose a model in it; the
 * plugin never changes a conversation's model itself.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repairModelsAfterUndo, type ContinueRuntime, type ModelSelectionFace } from '../../src/import-continue.ts'
import { needsModelRepair, readImport, statusView } from '../../src/import-files.ts'
import { UNDO_MODELS_FILE, parseUndoModels } from '../../src/import-contract.ts'
import { Continuer } from '../../src/import-routes.ts'

interface Fake {
  rt: ContinueRuntime
  selected: { id: string; selection: ModelSelectionFace }[]
  models: Map<string, ModelSelectionFace>
  routes: string[]
}

/** The faces the repair uses: stored conversations with a model each, the routes now, and the default for new chats. */
function fakeRuntime(o: { models: Record<string, ModelSelectionFace>; routes: string[]; fallback?: ModelSelectionFace; controller?: boolean }): Fake {
  const models = new Map(Object.entries(o.models))
  const selected: Fake['selected'] = []
  const fake: Fake = { selected, models, routes: [...o.routes], rt: undefined as unknown as ContinueRuntime }
  fake.rt = {
    sessionQuery: {
      observeSession: async (id) => {
        if (!models.has(id)) throw Object.assign(new Error(`no ${id}`), { code: 'SESSION_NOT_FOUND' })
        return { header: { id }, cursor: 0, data: { readEvents: async () => [], fork: async () => undefined }, [Symbol.dispose]: () => undefined }
      },
    },
    agents: { createFromData: async () => { throw new Error('not used') } },
    workspaceRegistry: {
      archivedSessionIds: [], resolveByPath: async () => undefined,
      create: async () => { throw new Error('not used') }, archiveSession: async () => undefined,
    },
    workingDirectory: { set: async (_agent, path) => path },
    sessionController: async () => o.controller === false ? undefined : {
      resolveAgent: async (id: string) => ({
        agent: {
          session: id,
          model: {
            current: () => models.get(id),
            select: (selection) => { selected.push({ id, selection }); models.set(id, selection) },
          },
        },
      }),
    },
    agentDefaultModel: () => ({ currentSelection: () => o.fallback ?? { provider: 'desk-gateway', model: 'own-model', reasoningEffort: 'high' } }),
    llm: () => ({ listProviders: () => fake.routes.map(id => ({ id })) }),
  }
  return fake
}

/** An undone import that had added the route `lab-gateway` and continued two older conversations here. */
function undone(t: { after(fn: () => void): void }, status: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oso-undo-models-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const data = join(root, 'data')
  const dir = join(data, 'oso', 'i', '1')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'report.json'), JSON.stringify({
    carry_conversations: true,
    sessions: [{ id: 'session-o1', title: 'Beam expander' }, { id: 'session-o2', title: 'Relay' }],
    providers: { status: 'merged', routes: [{ id: 'lab-gateway', result: 'added' }, { id: 'desk-gateway', result: 'conflict-kept-this-folder' }] },
    default_model: { kept: { provider: 'desk-gateway', model: 'own-model' }, older: { provider: 'lab-gateway', model: 'lab-model' } },
  }))
  writeFileSync(join(dir, 'continued.json'), JSON.stringify({ 'session-o1': 'session-c1', 'session-o2': 'session-c2' }))
  writeFileSync(join(dir, 'status.json'), JSON.stringify({ action: 'rollback', state: 'rolled-back', import_id: '1', error: null, kept_changed: [], ...status }))
  return { data, dir }
}

test('a kept conversation on a route the undo removed is recorded for the user to choose, once; others are left alone', async (t) => {
  const { data, dir } = undone(t)
  const f = fakeRuntime({
    models: { 'session-c1': { provider: 'lab-gateway', model: 'lab-model' }, 'session-c2': { provider: 'desk-gateway', model: 'own-model' } },
    routes: ['desk-gateway', 'deepseek'],
  })
  assert.equal(needsModelRepair(readImport(data, '1')), true)
  assert.deepEqual(statusView({ dataDir: data, shell: 'desktop' }, true).latest?.undoModels, { state: 'pending' })
  const result = await repairModelsAfterUndo(f.rt, data, '1')
  assert.deepEqual(result?.conversations, [{
    original: 'session-o1', child: 'session-c1', from: { provider: 'lab-gateway', model: 'lab-model' }, state: 'choose',
  }])
  // No conversation's model is changed by the plugin.
  assert.deepEqual(f.selected, [])
  assert.ok(existsSync(join(dir, UNDO_MODELS_FILE)))
  assert.equal(needsModelRepair(readImport(data, '1')), false)
  assert.equal(await repairModelsAfterUndo(f.rt, data, '1'), undefined, 'once')
  const view = statusView({ dataDir: data, shell: 'desktop' }, true).latest?.undoModels
  assert.deepEqual(view, { state: 'done', conversations: result!.conversations })
})

test('a route that is still there, or one the import did not bring, is not changed', async (t) => {
  const { data } = undone(t)
  const f = fakeRuntime({
    // c1: the imported route survived the undo (the profile was kept because the user changed it); c2: a route the
    // user deleted himself, not the import's.
    models: { 'session-c1': { provider: 'lab-gateway', model: 'lab-model' }, 'session-c2': { provider: 'gone-own', model: 'x' } },
    routes: ['desk-gateway', 'lab-gateway'],
  })
  assert.deepEqual((await repairModelsAfterUndo(f.rt, data, '1'))?.conversations, [])
  assert.deepEqual(f.selected, [])
})

test('when the undo left the model for new chats unusable too, the conversation is only recorded for the user to choose', async (t) => {
  const { data } = undone(t, { default_model_error: { code: 'IMPORT_UNDO_DEFAULT_MODEL_UNUSABLE', params: { route: 'lab-gateway', model: 'lab-model' } } })
  const f = fakeRuntime({
    models: { 'session-c1': { provider: 'lab-gateway', model: 'lab-model' }, 'session-c2': { provider: 'lab-gateway', model: 'lab-model' } },
    routes: ['deepseek'],
    fallback: { provider: 'lab-gateway', model: 'lab-model' },
  })
  const result = await repairModelsAfterUndo(f.rt, data, '1')
  assert.deepEqual(result?.conversations.map(c => [c.child, c.state, c.to]), [['session-c1', 'choose', undefined], ['session-c2', 'choose', undefined]])
  assert.deepEqual(f.selected, [])
})

test('nothing is decided before the runtime can tell: no controller or no routes yet', async (t) => {
  for (const o of [
    { controller: false, routes: ['desk-gateway'] },
    { controller: true, routes: [] },
  ]) {
    const { data, dir } = undone(t)
    const f = fakeRuntime({ models: { 'session-c1': { provider: 'lab-gateway', model: 'lab-model' } }, routes: o.routes, controller: o.controller })
    assert.equal(await repairModelsAfterUndo(f.rt, data, '1'), undefined, JSON.stringify(o))
    assert.ok(!existsSync(join(dir, UNDO_MODELS_FILE)))
    assert.deepEqual(f.selected, [])
    assert.deepEqual(statusView({ dataDir: data, shell: 'desktop' }, true).latest?.undoModels, { state: 'pending' })
  }
})

test('the Host continuer looks again on a later status read when the routes were not up yet', async (t) => {
  const { data, dir } = undone(t)
  const f = fakeRuntime({ models: { 'session-c1': { provider: 'lab-gateway', model: 'lab-model' } }, routes: [] })
  const continuer = new Continuer({ dataDir: data, shell: 'desktop' })
  continuer.attach(f.rt)
  await continuer.run(async () => undefined)
  await continuer.run(async () => undefined)
  assert.ok(!existsSync(join(dir, UNDO_MODELS_FILE)))
  f.routes.push('desk-gateway')
  await continuer.auto()
  assert.ok(existsSync(join(dir, UNDO_MODELS_FILE)))
  assert.deepEqual(f.selected, [])
  assert.equal(continuer.auto(), undefined, 'done: nothing more to do for this undo')
})

test('an undo without continued conversations has nothing to look at; the record reads tolerantly', (t) => {
  const { data, dir } = undone(t)
  writeFileSync(join(dir, 'continued.json'), '{}')
  assert.equal(needsModelRepair(readImport(data, '1')), false)
  assert.equal(statusView({ dataDir: data, shell: 'desktop' }, true).latest?.undoModels, undefined)
  assert.deepEqual(parseUndoModels({ conversations: [
    { original: 'session-o1', child: 'session-c1', from: { provider: 'a', model: 'b' }, state: 'set', to: { provider: 'c', model: 'd' } },
    { original: 'session-o2', child: 'not a session', from: { provider: 'a', model: 'b' }, state: 'choose' },
    { original: 'session-o3', child: 'session-c3', from: { provider: 'a', model: 'b' }, state: 'set' },
    'junk',
  ] }), { state: 'done', conversations: [
    { original: 'session-o1', child: 'session-c1', from: { provider: 'a', model: 'b' }, state: 'set', to: { provider: 'c', model: 'd' } },
  ] })
  assert.equal(parseUndoModels(null), undefined)
})
