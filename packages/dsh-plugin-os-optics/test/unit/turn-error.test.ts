import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FAILURE_CLASSES } from '../../src/connection-check.ts'
import { en, zh } from '../../src/client/locales.ts'
import { startEn, startZh } from '../../src/client/start-locales.ts'
import { failureText, turnFailure } from '../../src/client/turn-error.ts'

test('a failed model request in the chat gets the class Test connection gives it', () => {
  const cases: [string, string, string | undefined][] = [
    ['AUTH', '', 'auth'],
    ['QUOTA', '402: {"message":"Insufficient Balance"}', 'rate-limit'],
    ['INVALID_REQUEST', '400: {"message":"registry.ollama.ai/library/gemma:2b does not support tools","type":"api_error"}', 'no-tool-calls'],
    ['PI_AI_ERROR', '404 404 page not found', 'wrong-address'],
    ['TRANSPORT', 'Stream ended without finish_reason', 'cut-off'],
    ['TRANSPORT', 'Connection error.', 'unreachable'],
    ['CONTEXT_WINDOW_EXCEEDED', '400 The number of tokens to keep from the initial prompt is greater than the context length.', 'context'],
    ['HTTP_418', '418 teapot', undefined],
  ]
  for (const [code, message, expected] of cases) assert.equal(turnFailure(code, message)?.class, expected, `${code} ${message}`)
})

test('a failure that is not the model\'s is left to the runtime\'s words', () => {
  for (const code of [undefined, 'INTERRUPTED', 'ACCOUNT_SIGNED_OUT', 'ACCOUNT_SIGN_IN_REQUIRED', 'UNKNOWN']) {
    assert.equal(turnFailure(code, 'the model timed out: 401 forbidden'), undefined, String(code))
  }
})

test('the detail keeps the provider\'s words without a key', () => {
  const key = 'sk-ab12cd34ef56'
  const failure = turnFailure('INVALID_REQUEST', `400 bad parameter for ${key} (api_key=${key})`)
  assert.match(failure!.detail, /bad parameter/)
  assert.ok(!failure!.detail.includes(key))
})

test('every class reads as finished text in both languages', () => {
  for (const dict of [{ ...en, ...startEn }, { ...zh, ...startZh }]) {
    for (const failure of FAILURE_CLASSES) {
      const text = failureText(failure, key => dict[key])
      for (const part of [text.title, text.hint, text.technical ?? '-']) assert.ok(part !== '' && !/\{\w+\}/.test(part), `${failure}: ${part}`)
    }
  }
})
