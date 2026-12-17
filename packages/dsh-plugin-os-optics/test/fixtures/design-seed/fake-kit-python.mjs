// A fake "Kit Python" for the Host's seeder (`kitSeeder`): honours the round-9 contract interface of
// `python -m os_optics_kit.design_seed --workspace WS --design ID --node NODE --out-dir DIR` over the synthetic trees of
// `fake.ts` (`<WS>/.os-optics/designs/<ID>/nodes/<NODE>.json` = { project, name?, resources? }; `--node HEAD` resolves
// the design's HEAD). Prints one JSON object; exit 1 with {"status":"FAILED","error":{code,message}} on failure.
// It also appends its argv and the binding variables it saw to `<WS>/seed-calls.jsonl`, so a test can check them.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const argv = process.argv.slice(2)
function fail(code, message) {
  process.stdout.write(`${JSON.stringify({ status: 'FAILED', error: { code, message } })}\n`)
  process.exit(1)
}
const at = argv.indexOf('-m')
if (at < 0 || argv[at + 1] !== 'os_optics_kit.design_seed') fail('USAGE', `not the seeder module: ${argv.join(' ')}`)
const option = (name) => {
  const i = argv.indexOf(name)
  return i < 0 ? undefined : argv[i + 1]
}
const ws = option('--workspace')
const design = option('--design')
let node = option('--node')
const out = option('--out-dir')
if (!ws || !design || !node || !out) fail('USAGE', 'missing --workspace/--design/--node/--out-dir')
appendFileSync(join(ws, 'seed-calls.jsonl'), `${JSON.stringify({ argv, env: Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => k.startsWith('DSH_'))) })}\n`)
const store = join(ws, '.os-optics', 'designs', design)
if (!existsSync(join(store, 'refs', 'HEAD'))) fail('DESIGN_NOT_FOUND', `no design tree ${design}`)
if (node === 'HEAD') {
  const head = readFileSync(join(store, 'refs', 'HEAD'), 'utf8').trim()
  node = head.startsWith('ref: ') ? readFileSync(join(store, head.slice(5)), 'utf8').trim() : head
}
const file = join(store, 'nodes', `${node}.json`)
if (!existsSync(file)) fail('NODE_NOT_FOUND', `no node ${node}`)
const doc = JSON.parse(readFileSync(file, 'utf8'))
const writes = [[doc.name ?? 'project.json', `${JSON.stringify(doc.project, null, 1)}\n`],
  ...Object.entries(doc.resources ?? {})]
for (const [name, text] of writes) {
  const target = join(out, name)
  if (existsSync(target) && readFileSync(target, 'utf8') !== text) fail('OUTPUT_EXISTS', `${target} differs`)
}
const files = []
for (const [name, text] of writes) {
  writeFileSync(join(out, name), text)
  files.push(resolve(out, name))
}
process.stdout.write(`${JSON.stringify({ status: 'COMPLETED', project: files[0], files, node })}\n`)
