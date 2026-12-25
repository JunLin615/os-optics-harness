// Temporary measurement: how long the runtime's settings reads and writes take with this plugin.
import { test } from 'node:test'
const T = '../'
const { startWorkbenchRuntime } = await import(T + 'harness/runtime.mjs')
const { pluginTarball } = await import(T + 'support/plugin-tarball.ts')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
test('settings timing', { timeout: 240_000 }, async () => {
  const rt: any = await startWorkbenchRuntime({ label: 'timing', pluginTarball: pluginTarball(), composition: true, env: { NODE_OPTIONS: '--inspect=127.0.0.1:0' } })
  try {
    const url = /ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]+/.exec(rt.dshLog())![0]
    const ws = new WebSocket(url)
    await new Promise(r => { ws.onopen = r })
    let id = 0
    const waiting = new Map<number, (v: any) => void>()
    ws.onmessage = (m) => { const d = JSON.parse(String(m.data)); waiting.get(d.id)?.(d.result ?? d.error) }
    const cdp = (method: string, params = {}): Promise<any> => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
    const time = async (f: () => Promise<unknown>) => { const a = performance.now(); await f(); return Math.round(performance.now() - a) }
    const describe = () => rt.api('settings', 'describe', undefined, { args: {} })
    const write = (value: string) => rt.api('settings', 'mutate', undefined, { args: { ns: 'locale', ops: [{ op: 'set', path: ['preference'], value }] } })
    await sleep(6000)
    const view = await describe()
    const locale = view.namespaces.find((n: any) => n.ns === 'locale')
    console.log('LOCALE', JSON.stringify(locale.value), JSON.stringify(locale.schema).slice(0, 300), 'namespaces', view.namespaces.length)
    const reads = [], writes = [], paused = []
    for (let i = 0; i < 5; i++) reads.push(await time(describe))
    for (let i = 0; i < 6; i++) writes.push(await time(() => write(i % 2 ? 'en' : 'zh')))
    for (let i = 0; i < 4; i++) { await sleep(2500); paused.push(await time(() => write(i % 2 ? 'en' : 'zh'))) }
    const catalog = [], chosen = [], bare = []
    for (let i = 0; i < 4; i++) {
      catalog.push(await time(() => rt.api('models', 'catalog', undefined, { args: {} })))
      chosen.push(await time(() => fetch(`${rt.origin}/api/os-optics.default-model`, { headers: { cookie: rt.cookie } }).then(r => r.text())))
      bare.push(await time(() => fetch(`${rt.origin}/api/os-optics.design-mode`, { headers: { cookie: rt.cookie } }).then(r => r.text())))
    }
    console.log('PAGE', JSON.stringify({ catalog, chosen, bare }))
    console.log('RESULT', process.platform, JSON.stringify({ reads, writes, paused }))
    await cdp('Profiler.enable'); await cdp('Profiler.start')
    const from = performance.now()
    for (let i = 0; i < 4; i++) { await write(i % 2 ? 'en' : 'zh'); await sleep(1500) }
    const wall = performance.now() - from
    const { profile } = await cdp('Profiler.stop')
    const nodes = new Map<number, any>(profile.nodes.map((n: any) => [n.id, { ...n, self: 0 }]))
    profile.samples.forEach((s: number, i: number) => { nodes.get(s).self += (profile.timeDeltas[i] ?? 0) / 1000 })
    const name = (n: any) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split(/[\\/]/).slice(-3).join('/')}:${n.callFrame.lineNumber + 1}`
    const total = new Map<string, number>(), self = new Map<string, number>()
    const walk = (n: any, above: Set<string>): number => {
      const key = name(n)
      self.set(key, (self.get(key) ?? 0) + n.self)
      const inside = new Set(above).add(key)
      const sum = n.self + (n.children ?? []).reduce((s: number, c: number) => s + walk(nodes.get(c), inside), 0)
      if (!above.has(key)) total.set(key, (total.get(key) ?? 0) + sum)
      return sum
    }
    walk(profile.nodes[0] && nodes.get(profile.nodes[0].id), new Set())
    const top = (m: Map<string, number>, n: number, ok = (_: string) => true) => [...m].filter(([k]) => ok(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `  ${v.toFixed(0)} ${k}`).join('\n')
    console.log('PROFILE 4 writes, wall', Math.round(wall), '\nSELF\n' + top(self, 18) + '\nTOTAL\n' + top(total, 45) + '\nOURS\n' + top(total, 12, k => /dsh-plugin-os-optics|lib\/index\.js/.test(k) && /os-optics/.test(k)))
    ws.close()
  } finally { await rt.stop() }
})
