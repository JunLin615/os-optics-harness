/**
 * The workbench as the Conversation seat (contract C6), against the pinned runtime's own slot core: the plugin's `main`
 * registration shadows the runtime's conversation panel under the reserved key whichever registers first, a crash of the
 * workbench falls back to the runtime's conversation, unloading the plugin restores it, and a registration at the
 * runtime's own priority would throw (so the priority is not a free choice). `showWorkbench` only ever leaves a global
 * page; the diagnostics say which page the main cell shows.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { WORKBENCH_MAIN_KEY, showWorkbench, shownPanel, workbenchMainEntry } from '../../src/client/workbench-seat.ts'
import { diagnosticsText, type DiagnosticsInput } from '../../src/client/diagnostics.ts'

const SESSION_SLOT = 'osOptics.workbench.session'

interface StoredEntry { readonly options: { readonly key?: string; readonly priority?: number }; component(): unknown }
interface SlotCoreLike {
  register(options: Record<string, unknown>, component: () => unknown): () => void
  entriesOfSlot(key: string): readonly StoredEntry[]
  reportEntryError(key: string, entry: StoredEntry, error: unknown, info: { abdicate: boolean }): void
}

let loaded: Promise<new () => SlotCoreLike> | undefined
/** The pinned `@deepseek-ai/dsh-client-ui-slots` browser bundle's `SlotCore`, loaded once through its module-loader seam. */
function pinnedSlotCore(): Promise<new () => SlotCoreLike> {
  loaded ??= loadSlotCore()
  return loaded
}

async function loadSlotCore(): Promise<new () => SlotCoreLike> {
  const require = createRequire(import.meta.url)
  const file = join(dirname(require.resolve('@deepseek-ai/dsh-client-ui-slots/package.json')), 'lib/client.js')
  const g = globalThis as { window?: unknown }
  const before = g.window
  let exported: { SlotCore?: new () => SlotCoreLike } | undefined
  g.window = { __ModuleLoader__: { load: ({ factory }: { factory: (req: () => unknown) => unknown }) => { exported = factory(() => ({})) as never } } }
  try {
    await import(pathToFileURL(file).href)
  } finally {
    g.window = before
  }
  assert.ok(exported?.SlotCore, `${file} exports SlotCore`)
  return exported.SlotCore
}

/** A root entry declaring `main` as the runtime's layout does (keyed, root scope). */
function coreWithMain(SlotCore: new () => SlotCoreLike): SlotCoreLike {
  const core = new SlotCore()
  core.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' } } }, () => 'Root')
  return core
}
/** ui-conversation's own registration (default priority) and a global page. */
const conversation = (core: SlotCoreLike) => core.register({ name: 'main', key: 'conversation', children: { 'main.conversation': { kind: 'single', scope: 'session-maybe' } } }, () => 'ConversationPanel')
const plugins = (core: SlotCoreLike) => core.register({ name: 'main', key: 'plugins' }, () => 'Plugins')
const workbench = (core: SlotCoreLike) => core.register({ ...workbenchMainEntry(SESSION_SLOT, () => ({})) }, () => 'Workbench')
/** What AppFrame renders for a selected key: the cell's winning entry. */
const shown = (core: SlotCoreLike, key: string | null) => core.entriesOfSlot('main').find(e => e.options.key === (key ?? 'conversation'))?.component()

test('the workbench takes the reserved Conversation key, so showing a Session (selectPanel(null)) shows the workbench', async () => {
  const SlotCore = await pinnedSlotCore()
  assert.equal(WORKBENCH_MAIN_KEY, 'conversation')
  for (const order of ['runtime first', 'plugin first'] as const) {
    const core = coreWithMain(SlotCore)
    if (order === 'runtime first') { conversation(core); plugins(core); workbench(core) } else { workbench(core); conversation(core); plugins(core) }
    assert.equal(shown(core, null), 'Workbench', order)
    assert.equal(shown(core, 'plugins'), 'Plugins', `${order}: a global page stays reachable`)
    assert.deepEqual(core.entriesOfSlot('main').map(e => e.options.key).sort(), ['conversation', 'plugins'], `${order}: one cell per key`)
  }
})

test('a crashed workbench falls back to the runtime conversation; unloading the plugin restores it', async () => {
  const SlotCore = await pinnedSlotCore()
  const core = coreWithMain(SlotCore)
  conversation(core)
  const off = workbench(core)
  const ours = core.entriesOfSlot('main').find(e => e.options.key === 'conversation')!
  core.reportEntryError('main', ours, new Error('render crash'), { abdicate: true })
  assert.equal(shown(core, null), 'ConversationPanel', 'not a blank cell')
  off()
  assert.equal(shown(core, null), 'ConversationPanel')
  // A fresh registration (a plugin reload) takes the seat again.
  workbench(core)
  assert.equal(shown(core, null), 'Workbench')
})

test('the workbench priority is below the runtime conversation: the same priority would throw', async () => {
  const SlotCore = await pinnedSlotCore()
  const core = coreWithMain(SlotCore)
  conversation(core)
  assert.throws(() => core.register({ ...workbenchMainEntry(SESSION_SLOT, () => ({})), priority: 0 }, () => 'Workbench'), /priority/)
  const entry = workbenchMainEntry(SESSION_SLOT, () => ({}))
  assert.ok(entry.priority < 0, 'shadows the default-priority conversation')
  assert.deepEqual(entry.children, { [SESSION_SLOT]: { kind: 'single', scope: 'session-maybe' } })
})

function fakeLayout(active: string | null) {
  const selected: (string | null)[] = []
  let current = active
  return {
    selected,
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: current as never }), subscribe: () => () => undefined },
      selectPanel: (id: string | null) => { selected.push(id); current = id },
    },
  }
}

test('showWorkbench leaves a global page and never selects anything on the Conversation seat', () => {
  const onSeat = fakeLayout(null)
  assert.equal(showWorkbench(onSeat.layout as never), false)
  assert.deepEqual(onSeat.selected, [], 'no selectPanel call, so no pending host navigation is aborted')
  const onPlugins = fakeLayout('plugins')
  assert.equal(showWorkbench(onPlugins.layout as never), true)
  assert.deepEqual(onPlugins.selected, [null])
  assert.equal(showWorkbench(onPlugins.layout as never), false, 'a second call does nothing')
})

test('diagnostics say whether the workbench or a global page is shown', () => {
  const base: DiagnosticsInput = {
    pluginVersion: '0.0.0', generatedAt: '2026-12-17T00:00:00Z', hostLocale: 'en-US', viewerLocale: 'en', theme: 'light',
    presentation: 'docked', view: 'presentation', layoutPinned: false, runStatus: 'ready',
    viewer: { state: 'not-mounted', authenticated: false, poolSize: 0, capacity: 4, rejected: {} },
  }
  assert.match(diagnosticsText({ ...base, panel: shownPanel(null) }), /^Panel: workbench$/m)
  assert.match(diagnosticsText({ ...base, panel: shownPanel('plugins') }), /^Panel: plugins$/m)
  assert.doesNotMatch(diagnosticsText(base), /^Panel:/m)
})
