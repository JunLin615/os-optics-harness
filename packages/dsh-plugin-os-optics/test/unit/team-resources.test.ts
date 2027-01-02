import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { installTeamResources, resourceNote } from '../../src/team-resources.ts'

test('agent slots, jobs, CPU and memory vary independently, with partial telemetry allowed', () => {
  const busy = { cpu: () => 2, load: () => 19, memory: () => 1024, jobs: () => 3 }
  assert.match(resourceNote(0, 16, busy), /Slots":16,.*Parallelism":2,.*Bytes":1024,.*1m":19,.*Jobs":3/)
  const idle = { cpu: () => 16, load: () => 0, memory: () => 2 ** 34, jobs: () => 0 }
  assert.match(resourceNote(2, 2, idle), /Slots":0,.*Parallelism":16,.*Jobs":0/)
  const unknown = { ...idle, jobs: () => { throw Error('unavailable') }, load: () => NaN }
  assert.match(resourceNote(3, 1, unknown), /Slots":0,.*1m":null,.*Jobs":null/)
})

test('list_agents reads the optional runtime job registry before, during and after a job', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  await ctx.plugin({ name: 'snapshot', apply: installTeamResources })
  const snapshot = async () => {
    const decision = await (ctx as any).waterfall('tools/post-execute',
      { name: 'list_agents', agent: { id: 'lead' } }, { value: { running: 0, limit: 16 }, content: [] },
      async () => ({ kind: 'accept' }))
    return decision.content[0].text
  }
  assert.match(await snapshot(), /"callerVisibleActiveBackgroundJobs":null/)
  await ctx.plugin(LocalJobRegistry, {})
  // Capture the pinned runtime's job_list tool and compare against its view of this same registry.
  const tools = new Map<string, any>()
  ctx.provide('tools', { register: (tool: any) => tools.set(tool.name, tool) } as any)
  ctx.provide('systemPrompt', { section: () => {}, getSectionOrder: () => 1 } as any)
  await ctx.plugin(ToolJobs, {})
  const statuses = async () => (await tools.get('job_list').execute({}, { agent: { id: 'lead' } }))
    .map((row: { status: string }) => row.status)
  assert.deepEqual(await statuses(), [])
  assert.match(await snapshot(), /"callerVisibleActiveBackgroundJobs":0/)
  let finish!: () => void
  const id = ctx.jobs.start({
    kind: 'bash', label: 'test job', attached: true,
    run: () => ({
      done: new Promise(resolve => { finish = () => resolve({ status: 'completed' }) }),
      cancel: () => finish(),
    }),
  })
  assert.deepEqual(await statuses(), [])
  assert.match(await snapshot(), /"callerVisibleActiveBackgroundJobs":0/)
  ctx.jobs.detach(id)
  assert.deepEqual(await statuses(), ['running'])
  assert.match(await snapshot(), /"callerVisibleActiveBackgroundJobs":1/)
  finish()
  assert.equal((await ctx.jobs.wait(id, 1000)).status, 'completed')
  assert.deepEqual(await statuses(), ['completed'])
  assert.match(await snapshot(), /"callerVisibleActiveBackgroundJobs":0/)
})
