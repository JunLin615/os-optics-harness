import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resourceNote } from '../../src/team-resources.ts'

test('agent slots, jobs, CPU and memory vary independently, with partial telemetry allowed', () => {
  const busy = { cpu: () => 2, load: () => 19, memory: () => 1024, jobs: () => 3 }
  assert.match(resourceNote(0, 16, busy), /Slots":16,.*Parallelism":2,.*Bytes":1024,.*1m":19,.*Jobs":3/)
  const idle = { cpu: () => 16, load: () => 0, memory: () => 2 ** 34, jobs: () => 0 }
  assert.match(resourceNote(2, 2, idle), /Slots":0,.*Parallelism":16,.*Jobs":0/)
  const unknown = { ...idle, jobs: () => { throw Error('unavailable') }, load: () => NaN }
  assert.match(resourceNote(3, 1, unknown), /Slots":0,.*1m":null,.*Jobs":null/)
})
