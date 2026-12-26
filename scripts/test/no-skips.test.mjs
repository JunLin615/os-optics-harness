import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ROOT } from '../ci-plan.mjs'
import { skipsOf } from '../no-skips.mjs'

test('a TAP report fails the check when a test or suite skipped, and when it ran nothing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'oso-no-skips-'))
  t.after(() => { rmSync(dir, { recursive: true, force: true }) })
  writeFileSync(join(dir, 'a.test.mjs'), [
    "import { describe, test } from 'node:test'",
    "test('runs', () => {})",
    "test('a test that skips', { skip: 'set OS_OPTICS_KIT_BIN_DIR' }, () => {})",
    "describe('a suite that skips', { skip: 'no Kit' }, () => { test('inner', () => {}) })",
    "describe('a suite', () => { test('skips at run time', (t) => { t.skip('this Kit is older') }) })",
  ].join('\n'))
  writeFileSync(join(dir, 'b.test.mjs'), "import { test } from 'node:test'\ntest('runs', () => {})\n")
  const report = (file) => {
    const tap = join(dir, `${file}.tap`)
    // Without NODE_TEST_CONTEXT: with it the inner run reports to this one instead of its file.
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-reporter-destination=${tap}`, join(dir, file)], { cwd: dir, env, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    return tap
  }
  const check = (tap) => spawnSync(process.execPath, [join(ROOT, 'scripts/no-skips.mjs'), tap], { encoding: 'utf8' })
  const skipped = check(report('a.test.mjs'))
  assert.equal(skipped.status, 1)
  for (const name of ['a test that skips (set OS_OPTICS_KIT_BIN_DIR)', 'a suite that skips (no Kit)', 'skips at run time (this Kit is older)']) {
    assert.ok(skipped.stdout.includes(`::error title=skipped test::${name}`), skipped.stdout)
  }
  assert.equal(check(report('b.test.mjs')).status, 0)
  assert.equal(check(join(dir, 'missing.tap')).status, 1, 'no report')
  assert.deepEqual(skipsOf('TAP version 13\n1..0\n# tests 0\n'), { skipped: [], problem: 'the report ran no test' })
  assert.match(skipsOf('TAP version 13\nok 1 - x\n').problem, /no summary/)
})
