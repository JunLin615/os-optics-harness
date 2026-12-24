import { test } from 'node:test'
import assert from 'node:assert/strict'
import { projectViewerPane } from '../../src/client/project-viewer-pane.ts'
import { projectViewerEn, projectViewerZh } from '../../src/client/project-viewer-locales.ts'
import { en, zh } from '../../src/client/locales.ts'

const s = (state: string, extra: Record<string, string> = {}) => ({ workspacePath: '/p/w1', service: 'running' as const, state: state as never, ...extra })

test('a project the launcher serves says its Viewer is starting, or why it cannot run there', () => {
  assert.deepEqual(projectViewerPane('no-endpoint', s('requested'), '/p/w1'), { text: 'project.starting' })
  assert.deepEqual(projectViewerPane('no-endpoint', s('starting'), '/p/w1'), { text: 'project.starting' })
  assert.deepEqual(projectViewerPane('no-endpoint', s('running'), '/p/w1'), { text: 'project.starting' })
  assert.deepEqual(projectViewerPane('disconnected', s('starting'), '/p/w1'), { text: 'project.starting' })
  assert.deepEqual(projectViewerPane('disconnected', s('running'), '/p/w1'), {}) // the pool's own sentence, without the way home
  assert.deepEqual(projectViewerPane('no-endpoint', s('refused', { code: 'PROJECT_TOO_WIDE', reason: 'r' }), '/p/w1'), { text: 'project.tooWide', code: 'PROJECT_TOO_WIDE', reason: 'r' })
  assert.equal(projectViewerPane('no-endpoint', s('refused', { code: 'PROJECT_PRIVATE' }), '/p/w1')!.text, 'project.private')
  assert.equal(projectViewerPane('no-endpoint', s('refused', { code: 'PROJECT_MISSING' }), '/p/w1')!.text, 'project.missing')
  assert.equal(projectViewerPane('no-endpoint', s('off', { code: 'EMBED_ENDPOINT_UNPROTECTED' }), '/p/w1')!.text, 'project.unprotected')
  assert.deepEqual(projectViewerPane('no-endpoint', s('starting', { code: 'VIEWER_FAILED', reason: 'r' }), '/p/w1'), { text: 'project.startingAgain', code: 'VIEWER_FAILED', reason: 'r' })
  // Another try is offered where it can help, not for a folder that never gets a Viewer.
  const retry = (state: 'failed' | 'off' | 'refused', code?: string) => projectViewerPane('no-endpoint', s(state, code === undefined ? {} : { code }), '/p/w1')!.retry
  assert.deepEqual([retry('failed'), retry('off'), retry('refused', 'PROJECT_MISSING'), retry('refused', 'PROJECT_TOO_WIDE'), retry('refused', 'PROJECT_PRIVATE')],
    [true, true, true, undefined, undefined])
  assert.equal(projectViewerPane('no-endpoint', s('off', { code: 'EMBED_OTHER' }), '/p/w1')!.text, 'project.off')
  assert.deepEqual(projectViewerPane('no-endpoint', s('failed', { code: 'VIEWER_FAILED' }), '/p/w1'), { text: 'project.failed', code: 'VIEWER_FAILED', retry: true })
  })

test('the launcher\'s view does not apply to another workspace, the OS Optics workspace or a Viewer the pool explains', () => {
  assert.equal(projectViewerPane('no-endpoint', s('starting'), '/p/w2'), undefined)
  assert.equal(projectViewerPane('no-endpoint', s('startup'), '/p/w1'), undefined)
  assert.equal(projectViewerPane('no-endpoint', undefined, '/p/w1'), undefined)
  for (const state of ['connected', 'connecting', 'refused', 'no-session'] as const) assert.equal(projectViewerPane(state, s('running'), '/p/w1'), undefined)
})

test('every project sentence is in the workbench dictionary, in English and Chinese', () => {
  for (const key of Object.keys(projectViewerEn)) {
    assert.equal((en as Record<string, string>)[key], (projectViewerEn as Record<string, string>)[key])
    assert.ok((zh as Record<string, string>)[key] !== undefined && (projectViewerZh as Record<string, string>)[key] !== '')
    assert.ok(!/OS Optics workspace|OS Optics 工作区/.test((projectViewerEn as Record<string, string>)[key]!), key) // never "go back to the default"
  }
})
