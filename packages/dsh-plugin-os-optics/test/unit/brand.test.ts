import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_WORKSPACE_TITLES, DefaultTitleKeeper, KNOWN_DEFAULT_TITLES, OlderTitleKeeper, RUNTIME_DEFAULT_TITLE, defaultWorkspaceRename, placeholderKind,
  samePath, workspaceTitleOf, workspaceTitles, type WorkspaceRow,
} from '../../src/client/brand-logic.ts'
import type { ViewerLocale } from '../../src/client/viewer-protocol.ts'
import { brandEn, brandZh } from '../../src/client/brand-locales.ts'
import { headerEn, headerZh } from '../../src/client/workbench-locales.ts'
import { en, zh } from '../../src/client/locales.ts'
import { readProductInfo } from '../../src/client/product-client.ts'
import {
  PRODUCT_INFO_PATH, PRODUCT_INFO_ROUTE, PRODUCT_NAME, parseProductInfo, productInfoOf, productVersion,
} from '../../src/product-contract.ts'
import { currentProductInfo, defaultWorkspaceOf, installProductInfo } from '../../src/product-info.ts'

const DEFAULT = '/home/u/OS Optics/data/workspace'
const rows = (...r: [string, string, string][]): WorkspaceRow[] => r.map(([workspaceId, path, title]) => ({ workspaceId, path, title }))

test('the runtime-named default workspace gets the active locale\'s display name', () => {
  for (const locale of ['en', 'zh-CN'] as const) {
    const r = defaultWorkspaceRename(rows(['w1', DEFAULT, RUNTIME_DEFAULT_TITLE]), DEFAULT, locale)
    assert.deepEqual(r, { workspaceId: 'w1', title: DEFAULT_WORKSPACE_TITLES[locale] })
  }
})

test('switching the language renames the plugin\'s own title, and only once it differs', () => {
  const zhTitle = DEFAULT_WORKSPACE_TITLES['zh-CN']
  const enTitle = DEFAULT_WORKSPACE_TITLES.en
  assert.deepEqual(defaultWorkspaceRename(rows(['w1', DEFAULT, enTitle]), DEFAULT, 'zh-CN'), { workspaceId: 'w1', title: zhTitle })
  assert.deepEqual(defaultWorkspaceRename(rows(['w1', DEFAULT, zhTitle]), DEFAULT, 'en'), { workspaceId: 'w1', title: enTitle })
  assert.equal(defaultWorkspaceRename(rows(['w1', DEFAULT, enTitle]), DEFAULT, 'en'), undefined, 'already named')
})

test('a title the user chose is never touched, nor is another folder that happens to be called workspace', () => {
  assert.equal(defaultWorkspaceRename(rows(['w1', DEFAULT, 'My lab']), DEFAULT, 'en'), undefined)
  assert.equal(defaultWorkspaceRename(rows(['w1', DEFAULT, 'Workspace']), DEFAULT, 'en'), undefined, 'not one of the known spellings')
  assert.equal(defaultWorkspaceRename(rows(['w2', '/elsewhere/workspace', RUNTIME_DEFAULT_TITLE]), DEFAULT, 'en'), undefined)
  assert.equal(defaultWorkspaceRename(rows(['w1', DEFAULT, RUNTIME_DEFAULT_TITLE]), null, 'en'), undefined, 'no product data folder: nothing')
})

test('a display name another workspace already uses is not taken (titles are unique)', () => {
  const taken = rows(['w1', DEFAULT, RUNTIME_DEFAULT_TITLE], ['w2', '/other', DEFAULT_WORKSPACE_TITLES.en])
  assert.equal(defaultWorkspaceRename(taken, DEFAULT, 'en'), undefined)
})

/**
 * Clients of one runtime sharing its registry, as the runtime runs them: a rename is a write every client then sees
 * as a registry change. Returns the renames made until nothing more happens (or a cap that only a loop reaches).
 */
function shareRegistry(initialTitle: string, ...locales: ViewerLocale[]) {
  let registry: WorkspaceRow[] = rows(['w1', DEFAULT, initialTitle], ['w2', '/home/u/lab', 'My lab'])
  const clients = locales.map(locale => ({ locale, keeper: new DefaultTitleKeeper() }))
  const renames: { client: number; title: string; reason: string }[] = []
  const settle = (): void => {
    for (let round = 0; round < 50; round++) {
      let wrote = false
      for (const [i, c] of clients.entries()) {
        const r = c.keeper.next(registry, DEFAULT, c.locale)
        if (r === undefined) continue
        registry = registry.map(row => (row.workspaceId === r.workspaceId ? { ...row, title: r.title } : row))
        renames.push({ client: i, title: r.title, reason: r.reason })
        wrote = true
      }
      if (!wrote) return
    }
  }
  return {
    settle,
    renames,
    title: () => registry.find(r => r.workspaceId === 'w1')!.title,
    other: () => registry.find(r => r.workspaceId === 'w2')!.title,
    switchLocale: (client: number, locale: ViewerLocale) => { clients[client]!.locale = locale; clients[client]!.keeper.localeChanged() },
    userRenames: (title: string) => { registry = registry.map(row => (row.workspaceId === 'w1' ? { ...row, title } : row)) },
  }
}

test('two clients in different languages at once: each renames at most once, then the name stays', () => {
  for (const initial of [RUNTIME_DEFAULT_TITLE, DEFAULT_WORKSPACE_TITLES.en, DEFAULT_WORKSPACE_TITLES['zh-CN']]) {
    const shared = shareRegistry(initial, 'en', 'zh-CN')
    shared.settle()
    assert.ok(shared.renames.length <= 2, `${initial}: ${JSON.stringify(shared.renames)}`)
    assert.ok(new Set(shared.renames.map(r => r.client)).size === shared.renames.length, 'no client renamed twice')
    assert.ok(Object.values(DEFAULT_WORKSPACE_TITLES).includes(shared.title()), 'it ends on one of the product titles')
    // Further registry changes (the other client's rename, any other write) are only shown.
    const before = shared.renames.length
    shared.settle()
    assert.equal(shared.renames.length, before)
  }
})

test('a client that starts after another follows its own language once and does not answer later writes', () => {
  const shared = shareRegistry(DEFAULT_WORKSPACE_TITLES.en, 'zh-CN')
  shared.settle()
  assert.deepEqual(shared.renames, [{ client: 0, title: DEFAULT_WORKSPACE_TITLES['zh-CN'], reason: 'start' }])
  shared.userRenames(DEFAULT_WORKSPACE_TITLES.en) // another client's (or an earlier run's) title
  shared.settle()
  assert.equal(shared.renames.length, 1)
  assert.equal(shared.title(), DEFAULT_WORKSPACE_TITLES.en)
})

test('a language switch in this client renames once; the other client does not answer it', () => {
  const shared = shareRegistry(RUNTIME_DEFAULT_TITLE, 'en', 'en')
  shared.settle()
  assert.equal(shared.title(), DEFAULT_WORKSPACE_TITLES.en)
  const before = shared.renames.length
  shared.switchLocale(1, 'zh-CN')
  shared.settle()
  assert.deepEqual(shared.renames.slice(before), [{ client: 1, title: DEFAULT_WORKSPACE_TITLES['zh-CN'], reason: 'locale-change' }])
  shared.switchLocale(1, 'en')
  shared.settle()
  assert.equal(shared.title(), DEFAULT_WORKSPACE_TITLES.en)
  assert.equal(shared.renames.length, before + 2)
})

test('the keeper never touches a user title or another folder, whatever the reason', () => {
  const shared = shareRegistry('Interferometer bench', 'en', 'zh-CN')
  shared.settle()
  shared.switchLocale(0, 'zh-CN')
  shared.settle()
  assert.deepEqual(shared.renames, [])
  assert.equal(shared.title(), 'Interferometer bench')
  assert.equal(shared.other(), 'My lab')
})

test('the keeper waits for the registry to list the default folder before using its start', () => {
  const keeper = new DefaultTitleKeeper()
  assert.equal(keeper.next([], DEFAULT, 'en'), undefined)
  assert.equal(keeper.next(rows(['w1', DEFAULT, DEFAULT_WORKSPACE_TITLES.en]), null, 'zh-CN'), undefined, 'no data folder known yet')
  assert.deepEqual(keeper.next(rows(['w1', DEFAULT, DEFAULT_WORKSPACE_TITLES.en]), DEFAULT, 'zh-CN'),
    { workspaceId: 'w1', title: DEFAULT_WORKSPACE_TITLES['zh-CN'], reason: 'start' })
})

test('the default folder matches however the registry spells it', () => {
  const win = 'C:\\Users\\José\\OS Optics\\data\\workspace'
  assert.deepEqual(defaultWorkspaceRename(rows(['w1', 'c:/Users/José/OS Optics/data/workspace', RUNTIME_DEFAULT_TITLE]), win, 'en')?.workspaceId, 'w1')
  assert.ok(samePath(`${DEFAULT}/`, DEFAULT))
  assert.ok(!samePath(undefined, DEFAULT))
  assert.ok(KNOWN_DEFAULT_TITLES.includes(RUNTIME_DEFAULT_TITLE))
})

test('the header names a workspace as the registry does, else by its folder', () => {
  const titles = workspaceTitles(rows(['w1', DEFAULT, DEFAULT_WORKSPACE_TITLES.en], ['w2', '/p', '  ']))
  assert.equal(workspaceTitleOf(titles, `${DEFAULT}/`, 'workspace'), DEFAULT_WORKSPACE_TITLES.en)
  assert.equal(workspaceTitleOf(titles, '/p', 'p'), 'p', 'a blank title falls back to the folder name')
  assert.equal(workspaceTitleOf(undefined, DEFAULT, 'workspace'), 'workspace')
})

test('plan mode keeps the runtime\'s text; otherwise start or continue', () => {
  assert.equal(placeholderKind({ planActive: true, blank: true }), 'plan')
  assert.equal(placeholderKind({ planActive: true, blank: false }), 'plan')
  assert.equal(placeholderKind({ planActive: false, blank: true }), 'start')
  assert.equal(placeholderKind({ planActive: false, blank: false }), 'continue')
})

test('brand and header strings: en and zh carry the same keys, none empty, and name OS Optics, not the runtime product', () => {
  for (const [a, b] of [[brandEn, brandZh], [headerEn, headerZh]] as const) {
    assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort())
    for (const text of [...Object.values(a), ...Object.values(b)]) {
      assert.ok(text.trim() !== '')
      assert.doesNotMatch(text, /\bDSH\b|DeepSeek|Harness|Built on|基于|构建/, 'the product interface does not name the runtime')
    }
  }
  // The header strings are part of the workbench dictionary in both languages.
  for (const key of Object.keys(headerEn) as (keyof typeof headerEn)[]) {
    assert.equal(en[key], headerEn[key])
    assert.equal(zh[key], headerZh[key])
  }
  // The composer texts keep the runtime's affordances (commands and file references) and differ by Session state.
  for (const dict of [brandEn, brandZh]) {
    for (const key of ['placeholder.start', 'placeholder.continue'] as const) {
      assert.match(dict[key], /\//)
      assert.match(dict[key], /@/)
    }
    assert.notEqual(dict['placeholder.start'], dict['placeholder.continue'])
    assert.match(dict['version.product'], /\{version\}/)
  }
  // Settings → General → Current version names OS Optics only: no "Built on DeepSeek Harness" line and no runtime
  // version, as nowhere else in the product interface (the runtime's licence and notices ship with the app).
  for (const dict of [brandEn, brandZh]) {
    for (const [key, text] of Object.entries(dict)) {
      assert.doesNotMatch(text, /DeepSeek|Harness|Built on|构建/, `${key} does not promote the runtime`)
    }
    assert.ok(!('version.runtime' in dict) && !('version.runtimeUnknown' in dict))
  }
  assert.deepEqual(new Set(Object.values(DEFAULT_WORKSPACE_TITLES)), new Set([brandEn['workspace.default'], brandZh['workspace.default']]))
})

test('product info: the launcher\'s version and data folder, and nothing about the runtime', () => {
  const canonical = (d: string) => `${d}/workspace`
  const info = productInfoOf({ OS_OPTICS_VERSION: '1.1.0-rc.1', OS_OPTICS_DATA: '/d' }, canonical)
  assert.equal(info.name, PRODUCT_NAME)
  assert.equal(info.version, '1.1.0-rc.1')
  assert.equal(info.defaultWorkspace, '/d/workspace')
  assert.deepEqual(Object.keys(info).sort(), ['defaultWorkspace', 'name', 'schema', 'v', 'version'])
  assert.deepEqual(parseProductInfo(JSON.parse(JSON.stringify(info))), info, 'round-trips through JSON')
  // The import contract's name for the data folder is accepted too.
  assert.equal(productInfoOf({ OS_OPTICS_DATA_DIR: '/e' }, canonical).defaultWorkspace, '/e/workspace')
  const bare = productInfoOf({}, canonical)
  assert.equal(bare.version, null, 'not started by the OS Optics launcher')
  assert.equal(bare.defaultWorkspace, null)
  for (const bad of ['', 'v1.0', '1.0', '1.0.0 ', '1.0.0\n', 'latest', '1.0.0-<b>']) assert.equal(productVersion(bad), null, JSON.stringify(bad))
  for (const good of ['1.0.0', '1.1.0-rc.1', '0.17.0+git.9509256']) assert.equal(productVersion(good), good)
})

test('the Host answer is checked before the client shows it', () => {
  const ok = productInfoOf({ OS_OPTICS_VERSION: '1.1.0' }, d => d)
  assert.equal(parseProductInfo({ ...ok, schema: 'other' }), undefined)
  assert.equal(parseProductInfo({ ...ok, v: 2 }), undefined)
  // An earlier Host's `runtime` is not taken over.
  assert.deepEqual(parseProductInfo({ ...ok, runtime: { name: 'DeepSeek Harness', version: '0.3.0-rc.2' } }), ok)
  assert.equal(parseProductInfo([]), undefined)
  assert.equal(parseProductInfo({ ...ok, version: '<script>' })?.version, null)
  assert.equal(parseProductInfo({ ...ok, defaultWorkspace: 'a\0b' })?.defaultWorkspace, null)
})

test('the Host answer names no runtime: not its name, not the plugin\'s engines.dsh pin', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { engines: { dsh: string } }
  const answer = JSON.stringify(currentProductInfo({ OS_OPTICS_VERSION: '1.1.0-rc.1', OS_OPTICS_DATA: '/d' }))
  assert.ok(!answer.includes(manifest.engines.dsh), answer)
  assert.doesNotMatch(answer, /DeepSeek|Harness|runtime/i)
})

test('the default workspace is reported as the registry stores it: the real path when the folder exists', () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'oso-p2-'))
  try {
    const real = join(root, 'real-data')
    mkdirSync(join(real, 'workspace'), { recursive: true })
    symlinkSync(real, join(root, 'link-data'))
    assert.equal(defaultWorkspaceOf(join(root, 'link-data')), realpathSync.native(join(real, 'workspace')))
    assert.equal(defaultWorkspaceOf(join(root, 'missing')), join(root, 'missing', 'workspace'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the Host registers one exact GET route and answers it; the client reads it relative to the page', async () => {
  const routes: { path: string; methods: readonly string[]; fetch: (r: Request) => Promise<Response> }[] = []
  let disposed = 0
  const effects: (() => () => void)[] = []
  installProductInfo({
    inject: (_names, cb) => cb({
      connection: { fetch: { register: (route) => { routes.push(route); return async () => { disposed++ } } } },
      effect: (fn) => { effects.push(fn) },
    }),
  }, { OS_OPTICS_VERSION: '1.1.0-rc.1' })
  const stop = effects.map(fn => fn())
  assert.equal(routes.length, 1)
  assert.equal(routes[0]!.path, PRODUCT_INFO_PATH)
  assert.ok(routes[0]!.methods.includes('GET'))
  const response = await routes[0]!.fetch(new Request('http://127.0.0.1/api/os-optics.product'))
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const body = parseProductInfo(await response.json())
  assert.equal(body?.version, '1.1.0-rc.1')
  for (const s of stop) s()
  assert.equal(disposed, 1)

  const seen: string[] = []
  const state = await readProductInfo((async (input: RequestInfo | URL) => {
    seen.push(String(input))
    return routes[0]!.fetch(new Request('http://127.0.0.1/api/os-optics.product'))
  }) as typeof fetch)
  assert.deepEqual(seen, [PRODUCT_INFO_ROUTE])
  assert.ok(!PRODUCT_INFO_ROUTE.startsWith('/'), 'relative: resolved against the page base in a browser and in Desktop')
  assert.equal(state.state === 'ready' && state.info.version, '1.1.0-rc.1')
  assert.deepEqual(await readProductInfo((async () => new Response('nope', { status: 404 })) as typeof fetch), { state: 'unavailable' })
  assert.deepEqual(await readProductInfo((async () => { throw new TypeError('offline') }) as typeof fetch), { state: 'unavailable' })
})

test('older-folder records: the launcher\'s mark is shown in this client\'s language, once per start or switch', () => {
  const older = rows(['w1', '/old/data/workspace', 'workspace (older OS Optics folder)'], ['w2', '/home/u/proj', 'proj'], ['w3', '/old/x', 'x（旧 OS Optics 文件夹）'])
  const keeper = new OlderTitleKeeper()
  const first = keeper.next(older, 'zh-CN')
  assert.deepEqual(first, { workspaceId: 'w1', title: 'workspace（旧 OS Optics 文件夹）' })
  // One at a time; the next call moves on (the registry may not have answered yet).
  assert.equal(keeper.next(older, 'zh-CN'), undefined, 'w3 is already in zh; w2 is no older record')
  assert.equal(keeper.next(older, 'zh-CN'), undefined, 'done until the language changes')
  keeper.localeChanged()
  const renamed = rows(['w1', '/old/data/workspace', 'workspace（旧 OS Optics 文件夹）'], ['w2', '/home/u/proj', 'proj'], ['w3', '/old/x', 'x（旧 OS Optics 文件夹）'])
  const back = [keeper.next(renamed, 'en'), keeper.next(renamed, 'en')]
  assert.deepEqual(back, [{ workspaceId: 'w1', title: 'workspace (older OS Optics folder)' }, { workspaceId: 'w3', title: 'x (older OS Optics folder)' }])
  // A title another entry already has is not taken; a user's own title (no mark) is never touched.
  const clash = new OlderTitleKeeper()
  assert.equal(clash.next(rows(['a', '/p', 'w (older OS Optics folder)'], ['b', '/q', 'w（旧 OS Optics 文件夹）']), 'en'), undefined)
  assert.equal(new OlderTitleKeeper().next(rows(['a', '/p', 'My folder']), 'zh-CN'), undefined)
})
