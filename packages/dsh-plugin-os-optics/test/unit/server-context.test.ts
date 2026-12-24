import { test } from 'node:test'
import assert from 'node:assert/strict'
import { servedContext } from '../../src/server-context.ts'

/** A server that answers the given paths and nothing else; `asked` collects what it was asked. */
function server(answers: Record<string, unknown>): { fetcher: typeof fetch; asked: { url: string; headers: Headers }[] } {
  const asked: { url: string; headers: Headers }[] = []
  return {
    asked,
    fetcher: (async (url: string, init?: RequestInit) => {
      asked.push({ url, headers: new Headers(init?.headers) })
      const path = new URL(url).pathname
      return Object.hasOwn(answers, path) ? Response.json(answers[path]) : new Response('404 page not found', { status: 404 })
    }) as typeof fetch,
  }
}

test('vLLM and SGLang, Ollama and LM Studio each say what they run the model with', async () => {
  const listed = { object: 'list', data: [{ id: 'other', max_model_len: 1 }, { id: 'm', max_model_len: 8192 }] }
  assert.equal(await servedContext('http://10.0.0.9:8000/v1', 'm', server({ '/v1/models': listed }).fetcher), 8192)
  const plain = { object: 'list', data: [{ id: 'm', object: 'model' }] }
  const ps = { models: [{ name: 'm:latest', model: 'm:latest', context_length: 4096 }] }
  assert.equal(await servedContext('http://127.0.0.1:11434/v1/', 'm', server({ '/v1/models': plain, '/api/ps': ps }).fetcher), 4096)
  const studio = { models: [{ key: 'm', loaded_instances: [{ id: 'm', config: { context_length: 2048 } }], max_context_length: 131072 }] }
  assert.equal(await servedContext('http://127.0.0.1:1234/v1', 'm', server({ '/v1/models': plain, '/api/v1/models': studio }).fetcher), 2048)
})

test('a server that does not say, or answers something else, leaves it unknown', async () => {
  for (const answers of [
    {}, { '/v1/models': 'hello', '/api/ps': null, '/api/v1/models': [] }, { '/api/ps': { models: [{ model: 'other', context_length: 4096 }] } },
    { '/v1/models': { data: [{ id: 'm', max_model_len: '4096' }] } }, { '/api/v1/models': { models: [{ key: 'm', loaded_instances: [] }] } },
  ]) assert.equal(await servedContext('http://127.0.0.1:1/v1', 'm', server(answers).fetcher), undefined, JSON.stringify(answers))
  assert.equal(await servedContext('http://127.0.0.1:1/v1', 'm', (async () => { throw new Error('refused') }) as unknown as typeof fetch), undefined)
})

test('an https endpoint is not asked, and no key is sent', async () => {
  const gateway = server({})
  assert.equal(await servedContext('https://gateway.example/v1', 'm', gateway.fetcher), undefined)
  assert.equal(gateway.asked.length, 0)
  const local = server({})
  await servedContext('http://127.0.0.1:8000/v1', 'm', local.fetcher)
  assert.ok(local.asked.length > 0)
  for (const { headers } of local.asked) assert.equal(headers.has('authorization'), false)
})
