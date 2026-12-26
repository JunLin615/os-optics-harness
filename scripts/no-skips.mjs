#!/usr/bin/env node
// Fail when a node:test TAP report skipped anything: for CI jobs whose only purpose is to run tests that skip when their
// environment is missing (a real Kit, a Python), so that a changed environment fails the job instead of passing it empty.
// No dependencies.
//
//   node --test --test-reporter=spec --test-reporter-destination=stdout \
//     --test-reporter=tap --test-reporter-destination=report.tap <files>
//   node scripts/no-skips.mjs report.tap
//
// Exit 0: the report ran at least one test and skipped none; 1: a test or suite skipped, or the report is missing,
// empty or ran nothing.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The tests and suites a TAP report skipped, with their reasons, and why the report itself proves nothing, if it does not. */
export function skipsOf(tap) {
  const skipped = [...tap.matchAll(/^\s*ok \d+ - (.*?) # SKIP\b ?(.*)$/gm)].map(([, name, reason]) => ({ name, reason: reason.trim() }))
  const tests = Number(/^# tests (\d+)$/m.exec(tap)?.[1] ?? NaN)
  const problem = Number.isNaN(tests) ? 'the report has no summary (did the run end?)' : tests === 0 ? 'the report ran no test' : undefined
  return { skipped, problem }
}

function main(argv) {
  if (argv.length !== 1) {
    console.error('usage: node scripts/no-skips.mjs <tap report>')
    return 1
  }
  const file = argv[0]
  if (!existsSync(file)) {
    console.log(`::error title=skipped tests::${file} does not exist: the tests did not report`)
    return 1
  }
  const { skipped, problem } = skipsOf(readFileSync(file, 'utf8'))
  if (problem !== undefined) console.log(`::error title=skipped tests::${file}: ${problem}`)
  for (const { name, reason } of skipped) console.log(`::error title=skipped test::${name} (${reason || 'no reason given'})`)
  if (problem === undefined && skipped.length === 0) console.log(`${file}: no test skipped`)
  return problem === undefined && skipped.length === 0 ? 0 : 1
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2))
