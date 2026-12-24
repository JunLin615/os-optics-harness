import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WorkspaceViewerLease } from '../../src/client/workspace-viewer-client.ts'
import { LEASE_POLL_MS, LEASE_RENEW_MS } from '../../src/workspace-viewer-contract.ts'

function harness(answers: Array<Record<string, unknown> | number>) {
  const calls: Array<{ url: string; body: { workspace_path: string; holder: string; want: boolean }; keepalive?: boolean }> = []
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), keepalive: init.keepalive })
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!
    if (typeof answer === 'number') return new Response('{}', { status: answer })
    return Response.json(answer)
  }) as unknown as typeof fetch
  const lease = new WorkspaceViewerLease({
    fetcher, holder: 'holder-test-1',
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: (t) => { (t as { cleared: boolean }).cleared = true },
  })
  const settle = () => new Promise(resolve => setTimeout(resolve, 5))
  return { lease, calls, timers, settle }
}

test('a focused project gets a lease at once, asked again quickly while its Viewer is coming, then only renewed', async () => {
  const h = harness([{ service: 'running', state: 'requested' }, { service: 'running', state: 'starting' }, { service: 'running', state: 'running' }])
  h.lease.focus({ workspacePath: '/p/w1' })
  await h.settle()
  assert.deepEqual(h.calls[0]!.body, { workspace_path: '/p/w1', holder: 'holder-test-1', want: true })
  assert.equal(h.calls[0]!.url, 'api/os-optics.workspace-viewer')
  assert.deepEqual(h.lease.status.getSnapshot(), { workspacePath: '/p/w1', service: 'running', state: 'requested' })
  assert.equal(h.timers.at(-1)!.ms, LEASE_POLL_MS)
  h.timers.at(-1)!.fn(); await h.settle()
  assert.equal(h.lease.status.getSnapshot()!.state, 'starting')
  h.timers.at(-1)!.fn(); await h.settle()
  assert.equal(h.lease.status.getSnapshot()!.state, 'running')
  assert.equal(h.timers.at(-1)!.ms, LEASE_RENEW_MS)
})

test('another project: the old lease is no longer renewed; dispose gives the current one back', async () => {
  const h = harness([{ service: 'running', state: 'running' }])
  h.lease.focus({ workspacePath: '/p/w1' })
  await h.settle()
  const first = h.timers.at(-1)!
  h.lease.focus({ workspacePath: '/p/w2' })
  assert.equal(first.cleared, true)
  assert.equal(h.lease.status.getSnapshot(), undefined) // nothing known about w2 yet
  await h.settle()
  assert.equal(h.lease.status.getSnapshot()!.workspacePath, '/p/w2')
  h.lease.dispose()
  await h.settle()
  assert.deepEqual(h.calls.at(-1)!.body, { workspace_path: '/p/w2', holder: 'holder-test-1', want: false })
  assert.equal(h.calls.at(-1)!.keepalive, true)
  assert.equal(h.timers.at(-1)!.cleared, true)
  const count = h.calls.length
  h.lease.focus({ workspacePath: '/p/w3' })
  await h.settle()
  assert.equal(h.calls.length, count) // disposed: asks nothing more
})

test('a Host without the route leaves the status unknown (the pane keeps its own sentence)', async () => {
  const h = harness([404])
  h.lease.focus({ workspacePath: '/p/w1' })
  await h.settle()
  assert.equal(h.lease.status.getSnapshot(), undefined)
  h.lease.focus(undefined)
  await h.settle()
  assert.equal(h.calls.length, 1)
})

test('retry asks the Host once to have the launcher try again, and then follows the start closely', async () => {
  const h = harness([{ service: 'running', state: 'failed', code: 'VIEWER_FAILED' }, { service: 'running', state: 'requested' }, { service: 'running', state: 'running' }])
  h.lease.retry() // nothing is shown yet
  assert.equal(h.calls.length, 0)
  h.lease.focus({ workspacePath: '/p/w1' })
  await h.settle()
  const renewal = h.timers.at(-1)!
  assert.equal(renewal.ms, LEASE_RENEW_MS)
  h.lease.retry()
  await h.settle()
  assert.equal(renewal.cleared, true)
  assert.deepEqual(h.calls.at(-1)!.body, { workspace_path: '/p/w1', holder: 'holder-test-1', want: true, retry: true })
  assert.deepEqual(h.lease.status.getSnapshot(), { workspacePath: '/p/w1', service: 'running', state: 'requested' })
  assert.equal(h.timers.at(-1)!.ms, LEASE_POLL_MS)
  h.timers.at(-1)!.fn(); await h.settle()
  assert.equal('retry' in h.calls.at(-1)!.body, false)
})
