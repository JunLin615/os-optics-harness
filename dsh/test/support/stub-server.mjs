// Deterministic OpenAI-compatible (Chat Completions, SSE) loopback stub.
//
// The stub plays a scripted model. Every request is recorded with its headers and
// parsed body. Agent requests (those that declare tools) consume the next step of
// the script; auxiliary requests without tools (the runtime's session-title call)
// receive a fixed short text and do not advance the script.
//
// A script step is one of:
//   { toolCall: { id, name, arguments } }   stream one tool call, finish_reason tool_calls
//   { text }                                stream assistant text, finish_reason stop
//   { status, error }                       answer with an HTTP error and a JSON error body
// A step may carry `expect(request)`, which runs before answering and records any
// thrown assertion as a script violation, so the test can fail with its message.
// `script` may also be a function `(request, index)` returning the step, for runs
// whose agents (a lead and its subagents) send requests in no fixed order.

import http from 'node:http'

export const TITLE_TEXT = 'OS Optics fixture session'

export async function startStub({ script } = {}) {
  const requests = []
  const violations = []
  let step = 0
  const server = http.createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = null
      try { body = raw ? JSON.parse(raw) : null } catch { body = { unparsable: raw } }
      const record = { method: req.method, url: req.url, headers: req.headers, body }
      requests.push(record)

      if (req.method === 'GET' && /\/models$/.test(req.url)) {
        return json(res, 200, { object: 'list', data: [] })
      }
      if (req.method !== 'POST' || !/\/chat\/completions$/.test(req.url)) {
        violations.push(`unexpected request ${req.method} ${req.url}`)
        return json(res, 404, { error: { message: 'not served by the OS Optics stub' } })
      }

      const isAgentRequest = Array.isArray(body?.tools) && body.tools.length > 0
      record.kind = isAgentRequest ? 'agent' : 'auxiliary'
      if (!isAgentRequest) return streamText(res, body, TITLE_TEXT)

      const current = typeof script === 'function' ? script(record, step) : script?.[step]
      record.step = step
      step += 1
      if (!current) {
        violations.push(`agent request ${record.step} has no scripted step`)
        return json(res, 500, { error: { message: 'script exhausted' } })
      }
      if (current.expect) {
        try { current.expect(record) } catch (error) { violations.push(`step ${record.step}: ${error.message}`) }
      }
      if (current.status) return json(res, current.status, { error: current.error ?? { message: 'stub error' } })
      if (current.toolCall) return streamToolCall(res, body, current.toolCall)
      return streamText(res, body, current.text)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    port,
    baseURL: `http://127.0.0.1:${port}/v1`,
    origin: `http://127.0.0.1:${port}`,
    requests,
    violations,
    agentRequests: () => requests.filter((r) => r.kind === 'agent'),
    stepsUsed: () => step,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function json(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function chunk(body, delta, finishReason = null) {
  return { id: 'chatcmpl-os-optics', object: 'chat.completion.chunk', created: 1, model: body?.model ?? 'stub', choices: [{ index: 0, delta, finish_reason: finishReason }] }
}

function openStream(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  return (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function finish(res, send, body, finishReason) {
  send({ ...chunk(body, {}, finishReason), usage: { prompt_tokens: 64, completion_tokens: 8, total_tokens: 72 } })
  res.write('data: [DONE]\n\n')
  res.end()
}

function streamText(res, body, text) {
  const send = openStream(res)
  const half = Math.ceil(text.length / 2)
  send(chunk(body, { role: 'assistant', content: text.slice(0, half) }))
  send(chunk(body, { content: text.slice(half) }))
  finish(res, send, body, 'stop')
}

// The call id and name arrive in the first delta and the arguments in three
// fragments, as streaming servers send them.
function streamToolCall(res, body, { id, name, arguments: args }) {
  const send = openStream(res)
  const text = typeof args === 'string' ? args : JSON.stringify(args)
  const cut1 = Math.floor(text.length / 3)
  const cut2 = Math.floor((2 * text.length) / 3)
  send(chunk(body, { role: 'assistant', content: null, tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '' } }] }))
  for (const part of [text.slice(0, cut1), text.slice(cut1, cut2), text.slice(cut2)]) {
    send(chunk(body, { tool_calls: [{ index: 0, function: { arguments: part } }] }))
  }
  finish(res, send, body, 'tool_calls')
}
