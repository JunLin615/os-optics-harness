/** The workspace instructions once per conversation (src/instructions-once.ts). */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { NOTE, instructionsOnce } from '../../src/instructions-once.ts'

type Change = { action: string; scope: string; digest?: string }
const message = (text: string, changes: Change[], more: object = {}) =>
  ({ role: 'user', id: text, content: [{ type: 'text', text }], source: { kind: 'agent-instructions', form: 'instructions', changes, ...more } })
const baseline = (text: string, digest: string, identity: string) =>
  message(text, [{ action: 'set', scope: 'AGENTS.md', digest }], { baseline: true, baselineIdentity: identity })
const prompt = { role: 'user', id: 'p', content: [{ type: 'text', text: 'Go on.' }], source: { kind: 'user' } }

/** A session whose log is `log` and whose surface shows the messages from `from` on. */
const session = (log: object[], from = 0) => ({
  surface: { nodes: log.map((_, seq) => seq).slice(from) },
  eventAt: (seq: number) => (log[seq] === undefined ? undefined : { type: 'user/message', data: log[seq] }),
})
const first = baseline('RULES', 'a', 'root')
const again = baseline('RULES', 'a', 'folder')
const texts = (messages: readonly any[]): string[] => messages.map(m => m.content[0].text)

describe('instructionsOnce', () => {
  test('a baseline the conversation shows becomes one line with the runtime\'s own record; other messages stay', () => {
    const out = instructionsOnce(session([first]), [prompt, again])
    assert.deepEqual(texts(out), ['Go on.', NOTE])
    assert.deepEqual((out[1] as any).source, again.source)
    assert.equal(out[0], prompt)
  })

  test('the first baseline, and one with a changed, added or removed file, goes through', () => {
    const two = message('TWO', [{ action: 'set', scope: 'AGENTS.md', digest: 'a' }, { action: 'set', scope: 'x/AGENTS.md', digest: 'b' }], { baseline: true })
    const gone = message('GONE', [{ action: 'remove', scope: 'AGENTS.md' }], { baseline: true })
    for (const [log, next] of [[[], first], [[first], baseline('NEW', 'b', 'folder')], [[first], two], [[two], again], [[first], gone]] as const) {
      const messages = [next]
      assert.deepEqual(texts(instructionsOnce(session([...log]), messages)), texts(messages))
    }
    // After an update of single files the next baseline is sent in full: the line would stand for more than one message.
    const changed = message('CHANGED', [{ action: 'replace', scope: 'AGENTS.md', digest: 'b' }])
    assert.deepEqual(texts(instructionsOnce(session([first, changed]), [again])), ['RULES'])
    assert.deepEqual(texts(instructionsOnce(session([first, changed]), [baseline('CHANGED', 'b', 'folder')])), ['CHANGED'])
    const nested = message('NESTED', [{ action: 'set', scope: 'x/AGENTS.md', digest: 'b' }])
    assert.deepEqual(texts(instructionsOnce(session([first, nested]), [two])), ['TWO'])
  })

  test('a compaction that keeps only the line brings the first baseline back, once', () => {
    const line = instructionsOnce(session([first]), [again])[0] as any
    const log = [first, line, prompt]
    assert.deepEqual(texts(instructionsOnce(session(log), [prompt])), ['Go on.'])
    const out = instructionsOnce(session(log, 1), [prompt]) as any[]
    assert.deepEqual(texts(out), ['Go on.', 'RULES'])
    assert.deepEqual(out[1].source, again.source)
    assert.notEqual(out[1].id, first.id)
    const after = session([...log, out[1]], 1)
    assert.deepEqual(texts(instructionsOnce(after, [prompt])), ['Go on.'])
    // Both folded away: the runtime sends the baseline itself.
    assert.deepEqual(texts(instructionsOnce(session(log, 2), [prompt, again])), ['Go on.', 'RULES'])
  })
})
