/**
 * What the chat says under a turn that ended in an error (component: `TurnError.tsx`): the cause and the hint
 * Test connection gives for the same failure, from the code and the message the runtime keeps with the turn.
 */
import { FIRST_MESSAGE_TOKENS, RECOMMENDED_CONTEXT_TOKENS, classifyFailure, failureDetail, type FailureClass } from '../connection-check.ts'
import type { WorkbenchDict } from './locales.ts'
import { failureKeys } from './onboarding.ts'
import { PLAIN_TEST_HINT, fill, type StartDict } from './start-locales.ts'

/** Codes of a failed model request. Any other code (the app closed, a sign-out, a plugin error) is not the model's. */
const MODEL_CODES: ReadonlySet<string> = new Set([
  'ACCOUNT_QUOTA', 'ACCOUNT_TOKEN_INVALID', 'AUTH', 'CONTENT_REFUSED', 'CONTEXT_WINDOW_EXCEEDED', 'EMPTY_RESPONSE',
  'INVALID_CREDENTIAL', 'INVALID_REQUEST', 'INVALID_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE',
  'MISSING_CREDENTIAL', 'MODEL_UNSUPPORTED', 'NO_ADAPTER', 'NO_CREDENTIAL_STORE', 'PI_AI_ERROR', 'QUOTA', 'RATE_LIMIT', 'REPEATED_CALLS',
  'SERVER', 'STREAM_CLOSED', 'TIMEOUT', 'TRANSPORT', 'UNKNOWN_MODEL',
])

export interface TurnFailure {
  /** What went wrong, when Test connection has words for it. */
  readonly class: Exclude<FailureClass, 'other'> | undefined
  /** The provider's own words, without keys, tokens or the home folder. */
  readonly detail: string
}

/**
 * Read a failed turn.
 * @param code - the failure code of the turn, if any.
 * @param message - its message.
 * @returns the failure, or undefined when it is not a model request's.
 */
export function turnFailure(code: string | undefined, message: string): TurnFailure | undefined {
  if (code === undefined || !(MODEL_CODES.has(code) || /^HTTP_\d{3}$/.test(code))) return undefined
  const failure = classifyFailure({ code, message })
  return { class: failure === 'other' ? undefined : failure, detail: failureDetail({ message }, [], 2000) }
}

/**
 * The words for a failure class: its cause, what to try, and the exact setting names where the hint leaves them out.
 * @param failure - the class.
 * @param t - translate function over the workbench dictionary.
 */
export function failureText(failure: FailureClass, t: (key: keyof WorkbenchDict) => string): { title: string; hint: string; technical?: string } {
  const keys = failureKeys(failure)
  const tStart = t as unknown as (key: keyof StartDict) => string
  const say = (text: string): string => fill(text, { min: FIRST_MESSAGE_TOKENS, n: RECOMMENDED_CONTEXT_TOKENS })
  // Hints that name settings by their environment variable read in plain words here; the exact names stay in the details.
  const plain = PLAIN_TEST_HINT[failure]
  return plain === undefined
    ? { title: t(keys.title), hint: say(t(keys.hint)) }
    : { title: t(keys.title), hint: say(tStart(plain)), technical: `${tStart('test.technical')}: ${say(t(keys.hint))}` }
}
