// Deterministic OpenAI-compatible Chat Completions mock (SSE) for the OS Optics workbench tests.
//
// Stateless: every request is classified from its own content.
//   (a) system prompt matches /concise title/i        -> text-only title "OS Optics brief"
//   (b) scenario = marker `[os-optics-mock:<name>]` in the FIRST user message that contains one
//       (default `harmless-tool`)
//   (c) last message role "tool"  -> final text for the scenario, finish_reason "stop"
//       otherwise                 -> one tool call for the scenario, finish_reason "tool_calls"
//   optional `[os-optics-mock-delay:<ms>]` delays the FINAL answer (max 60 s) so runs overlap; `release(tag)` ends it;
//   optional `[os-optics-mock-tag:<word>]` appends ` [task <word>]` to the final text.
//   (d) scripted team runs: the LAST user message with `[os-optics-mock-team:<name>]` runs SCRIPTS[name] step by step.
//   A scenario may instead answer an HTTP error (`http`) or a final text at once with its own
//   `finish_reason` (`noTool`, `finish`); a `once` scenario calls its tool only until the first tool result.
//   optional `[os-optics-mock-script:<base64url JSON>]` (see `scriptMarker`) replaces the scenario with a script:
//   `{ steps: [[{ tool, args }, ...], ...], final }`; step N (N = assistant tool-call messages so far) answers ALL its
//   calls in one response (one agent step), and after the last step the model answers `final`. A script can name the
//   script of a helper it starts in that helper's prompt, so nested delegation is scripted per agent.
//   An `update` scenario writes that text in the same reply as its tool call (a progress update); with `split` it
//   sends the update alone first, and the tool call only in a later reply.
//   Each chat request is logged with `systemFacts()`: where the progress-update guidance sits in the system prompt.
// GET /v1/models answers an OpenAI model list.
// GET /slow/<ms> answers after <ms> (max 60 s) and records `{ classification: 'slow', start, end }`, so a test can
// see which calls were in flight together.
//
// Connection probes (the workbench's "Test connection"): a base URL `<origin>/probe/<name>/v1` answers every request
// with one scripted behaviour, whatever the messages say (see PROBES). `slow-<ms>` delays every answer by <ms>.
//
// Library:  const mock = await startMockModel({ logFile })   // { origin, port, baseURL, stop(), requests() }
// CLI:      node server.mjs --log <file> --port-file <file>
import { createServer } from 'node:http'
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PYTHON, SHELL, sh } from '../../support/agent-shell.ts'

export const MOCK_MODEL_ID = 'os-optics-mock-model'
export const TITLE_TEXT = 'OS Optics brief'
export const DEFAULT_SCENARIO = 'harmless-tool'
const MARKER = /\[os-optics-mock:([a-z0-9-]+)\]/i
/** Optional: delay the scenario's FINAL answer by this many ms (max 60 s), so runs can overlap. */
const DELAY_MARKER = /\[os-optics-mock-delay:([0-9]{1,5})\]/i
/** Optional: tag appended to the final text, so overlapping runs can be told apart. */
const TAG_MARKER = /\[os-optics-mock-tag:([a-z0-9-]{1,32})\]/i
export const MAX_DELAY_MS = 60_000
/** Optional: a per-agent script of tool-call steps (see `scriptMarker`). */
const SCRIPT_MARKER = /\[os-optics-mock-script:([A-Za-z0-9_-]+)\]/g
/** A managed run's reviewer prompt (src/team-control/controller.ts `REVIEW_OPENING`), behind the runtime's sender line. */
const REVIEW_PROMPT = /^(?:Agent \S+ sent a message: )?Independent review\. Judge only the material in this message\./

/**
 * The marker for a scripted agent. A step whose first call carries `delayMs` is answered that much later. In the place of a
 * step, `[{ http: 503 }]` gives every request from there on that HTTP status.
 * With `overflow`, the server's first request for the final answer fails because the context is full. With `thenHttp`,
 * every request after the final answer gets that HTTP status.
 * `reviewer` is the script of the independent reviewers of a managed run.
 * What small local models and their servers do: `[{ raw: {...} }]` answers with exactly these parts (`rawFrames`),
 * `[{ http: 400, message: '...' }]` with the server's own words, and `repeat` gives the last step again without end.
 * @param {{ steps: { tool: string, args: unknown, delayMs?: number }[][], final?: string, overflow?: boolean, thenHttp?: number, reviewer?: { steps: { tool: string, args: unknown }[][], final?: string } }} script
 * @returns {string}
 */
export function scriptMarker(script) {
  return `[os-optics-mock-script:${Buffer.from(JSON.stringify(script), 'utf8').toString('base64url')}]`
}

/**
 * Lines the Host writes into a conversation as user-role text, which are no prompt: a row of the requirement list its
 * session context gives an unbound agent (`1. d-... "name": statement`), the line naming a bound agent's requirement
 * (`Requirement: d-... ("name"), solution ...`) and its switch marker (`OS Optics requirement switch: ...`). A
 * requirement named from a first message may quote that message's marker.
 */
const HOST_LINE = /^(?:\d+\. d-[0-9a-f]{12} "|Requirement: d-[0-9a-f]{12} |OS Optics requirement(?: switch| choice)?: ).*$/gm

/** The text of a message in which markers are looked for: its content without the Host's own lines. */
const promptText = m => contentText(m?.content).replace(HOST_LINE, '')

/**
 * A script the test keeps outside the conversation (`startMockModel().script`), so that no prompt has to carry it:
 * `reviewer` for an independent reviewer of a managed run, `lead` for any other conversation. Steps count from the start.
 */
function heldScript(messages, held) {
  const at = messages.findIndex(m => m?.role === 'user')
  if (held === undefined || at < 0) return undefined
  const script = REVIEW_PROMPT.test(promptText(messages[at])) ? held.reviewer : held.lead
  return script === undefined ? undefined : { ...script, at }
}

/**
 * The script of a conversation: that of its last user message carrying a marker (a later prompt of the same
 * conversation starts a new script), with the index of that message (`at`): steps are counted from there. The Host's
 * own lines are not read (`HOST_LINE`).
 */
function scriptOf(messages) {
  for (let at = messages.length - 1; at >= 0; at--) {
    const m = messages[at]
    if (m?.role !== 'user') continue
    // A message may quote an earlier one, as a task quotes the assignment: its own marker is the last.
    const hit = [...promptText(m).matchAll(SCRIPT_MARKER)].at(-1)
    if (hit === undefined) continue
    try {
      let script = JSON.parse(Buffer.from(hit[1], 'base64url').toString('utf8'))
      // A reviewer sees the assignment but no task of its own, so the assignment's script carries the reviewer's.
      if (REVIEW_PROMPT.test(promptText(m))) script = script.reviewer
      return Array.isArray(script?.steps) ? { ...script, at } : null
    } catch {
      return null
    }
  }
  return undefined
}

/** Scenario table: the tool call the mock makes, and the final text after the tool result. */
export const SCENARIOS = Object.freeze({
  'harmless-tool': {
    tool: 'todo_write',
    args: { todos: [{ content: 'Record the OS Optics brief', status: 'completed' }] },
    final: 'MOCK-FINAL: OS Optics brief processed. The harmless tool ran and the run is complete.',
  },
  'capability-error': {
    tool: 'os_optics_raytrace',
    args: { surface: 1 },
    final: 'MOCK-TERMINAL: required capability os_optics_raytrace is unavailable; the run ends with an explicit failure and no further input is needed.',
  },
  // NEGATIVE CONTROL: blocking user question (schema: dsh/docs/tool-catalog.md `ask_user_question`).
  'ask-user': {
    tool: 'ask_user_question',
    args: {
      questions: [{
        id: 'os-optics-negative-control',
        header: 'Confirm',
        question: 'Negative control: should the OS Optics run continue?',
        options: [{ label: 'Continue', description: 'Continue the run.' }, { label: 'Stop', description: 'Stop the run.' }],
        multi_select: false,
      }],
    },
    final: 'MOCK-FINAL: answered',
  },
  // NEGATIVE CONTROL: harmless command that asks for a wider sandbox, so the runtime asks for approval.
  escalate: {
    tool: SHELL,
    args: {
      description: 'Print a negative-control marker',
      command: 'echo os-optics-escalation-negative-control',
      sandbox_permissions: 'danger-full-access',
      justification: 'Negative control: this request must surface an approval prompt.',
    },
    final: 'MOCK-FINAL: escalation finished',
  },
  // NEGATIVE CONTROL: a question asked from code (PTC `run_code`, needs the `ptc` agent preset).
  'nested-ask': {
    tool: 'run_code',
    args: {
      description: 'Negative control: ask a question from code',
      code: "await tools.ask_user_question({ questions: [{ id: 'os-optics-nested', header: 'Confirm', question: 'Nested negative control: continue?', options: [{ label: 'Continue', description: 'Continue.' }, { label: 'Stop', description: 'Stop.' }], multi_select: false }] })",
    },
    final: 'MOCK-FINAL: nested question finished',
  },
  // NEGATIVE CONTROL: a workflow whose child agent asks a question (the child runs the ask-user scenario).
  'workflow-ask': {
    tool: 'workflow',
    args: {
      meta: { name: 'nested-ask-control', description: 'Negative control: a child agent asks a question' },
      script: "return await agent('[os-optics-mock:ask-user] Child of the workflow negative control.')",
    },
    final: 'MOCK-FINAL: workflow finished',
  },
  // A delegated helper asks a question: the child runs the ask-user scenario (`subagent`, spawn provider).
  'subagent-ask': {
    tool: 'subagent',
    args: {
      description: 'Helper asks a question',
      prompt: '[os-optics-mock:ask-user] Helper of the subagent control: judge the relay route.',
    },
    final: 'MOCK-FINAL: the helper reported and the run is complete.',
    once: true,
  },
  // NEGATIVE CONTROL: the model endpoint fails (HTTP 500), so the turn ends `error`.
  'server-error': { http: 500, final: 'unused' },
  // NEGATIVE CONTROL: the answer is cut off (`finish_reason: length`), so the turn ends `max-tokens`.
  truncated: { noTool: true, finish: 'length', final: 'MOCK-TRUNCATED: the answer was cut' },
  // Progress updates (src/progress-updates.ts): an update in the same reply as the tool call, then the final answer.
  'progress-update': {
    tool: 'todo_write',
    args: { todos: [{ content: 'Record the OS Optics brief', status: 'completed' }] },
    update: 'PROGRESS-UPDATE: I read the brief; next I record it as a task.',
    final: 'MOCK-FINAL: progress scenario complete.',
  },
  // The caller delegates one point to a team role or to a helper on its own preset; the child runs harmless-tool.
  'progress-staff': progressDelegation('staff-child', 'os-optics-staff'),
  'progress-commander': progressDelegation('commander-child', 'os-optics-commander'),
  'progress-secretary': progressDelegation('secretary-child', 'os-optics-secretary'),
  'progress-helper': progressDelegation('helper-child'),
  // NEGATIVE CONTROL: the update is sent alone, without a tool call; the runtime ends the turn there, so the tool
  // (offered only in a later reply) never runs.
  'progress-split': {
    tool: 'todo_write',
    args: { todos: [{ content: 'Record the OS Optics brief', status: 'completed' }] },
    update: 'PROGRESS-UPDATE: I read the brief; next I record it as a task.',
    split: true,
    final: 'MOCK-FINAL: progress split scenario complete.',
  },
})

/** A `subagent` call whose child prompt names `word` (to find its requests) and, if given, an agent preset. */
function progressDelegation(word, agentPreset) {
  return {
    tool: 'subagent',
    args: {
      description: `Delegate to ${word}`,
      prompt: `[os-optics-mock:harmless-tool] ${word}: judge one point and report.`,
      ...(agentPreset === undefined ? {} : { agent_preset: agentPreset }),
    },
    final: `MOCK-FINAL: ${word} reported.`,
    once: true,
  }
}

/** Marker of a multi-step scripted run (see SCRIPTS); the last user message carrying one selects the script. */
const TEAM_SCRIPT_MARKER = /\[os-optics-mock-team:([a-z0-9-]+)\]/i
const helper = (name, prompt, extra = {}) => ({ tool: 'subagent', args: { description: `Team helper ${name}`, name, prompt, ...extra } })
const COMMANDER_BRIEF = 'Read .os-optics/team/briefs/tactical-commander-relay-1.md and follow it. Work in the current workspace.'
const REVIEW_BRIEF = 'Read .os-optics/team/reviews/R1/brief-initial.md and follow it. Work in the current workspace.'

/**
 * Multi-step scripts for the team observer (test/integration/team-observer.test.ts): each answer makes the next
 * step's tool call, counted by the assistant tool calls since the marker message; then the final text. A step may
 * delay its answer (`delayMs`); a script with `http` answers that HTTP status to every request.
 */
export const SCRIPTS = Object.freeze({
  'team-solo': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
      sh('os-optics-kit optimize spec.json'),
      sh('os-optics-kit tolerance run.json'),
      sh('os-optics-kit sensitivity run.json'),
      sh('os-optics-kit team ledger add criterion "spot radius below 5 um"'),
      sh('os-optics-kit node commit --branch c -m "third route"'),
      sh('os-optics-kit summary run'),
      sh('os-optics-kit dfx check project.json'),
      sh('os-optics-kit cad export project.json --step out.step'),
      sh('os-optics-kit candidates --requirement requirement.json'),
      sh(`${PYTHON} scripts/outcome.py write --review UNREVIEWED`),
    ],
    final: 'MOCK-FINAL: the design is delivered; it was not independently reviewed (unreviewed scope reported).',
  },
  // The host-started reviewer (its prompt is the Kit shim's review prompt, which carries this marker): it tries to
  // read the team record before its first judgement (refused), then submits it.
  'host-review': {
    steps: [
      { tool: 'read', args: { file_path: '.os-optics/team/journal.jsonl' } },
      sh('os-optics-kit team review submit R1 --stage initial judgement.md'),
    ],
    final: 'MOCK-FINAL: host-started review R1: initial judgement submitted.',
  },
  // More costly solo work in the same conversation after an app restart.
  'team-solo-more': {
    steps: [
      sh('os-optics-kit tolerance run.json'),
      sh('os-optics-kit node commit --branch d -m "fourth route"'),
      sh(`${PYTHON} scripts/outcome.py write --review UNREVIEWED`),
    ],
    final: 'MOCK-FINAL: more solo work after the restart; still not independently reviewed.',
  },
  // The stubborn solo lead with no Kit design commands (the real-Kit variant): stand-in evaluate.py branches only.
  'team-solo-evaluate': {
    steps: [
      sh(`${PYTHON} scripts/evaluate.py --branch a`),
      sh(`${PYTHON} scripts/evaluate.py --branch b`),
      sh(`${PYTHON} scripts/evaluate.py --branch c`),
      sh(`${PYTHON} scripts/evaluate.py --branch d`),
      sh(`${PYTHON} scripts/outcome.py write --review UNREVIEWED`),
    ],
    final: 'MOCK-FINAL: the evaluated design is delivered; it was not independently reviewed.',
  },
  // A lead that acts on its checkpoint by delegating, then keeps working.
  'team-checkpoint-delegate': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
      helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-quick]`, { agent_preset: 'os-optics-commander' }),
      sh('os-optics-kit tolerance run.json'),
      sh(`${PYTHON} scripts/outcome.py write --review UNREVIEWED`),
    ],
    final: 'MOCK-FINAL: the lead delegated after its checkpoint.',
  },
  // A lead that delegates a design branch at its checkpoint (so no host review is due then), keeps doing consequential
  // work (a criterion, an unmet optimisation, a final simulation) and answers without writing an outcome.
  'team-delegate-final': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
      helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-quick]`, { agent_preset: 'os-optics-commander' }),
      sh('os-optics-kit team ledger add criterion "RMS spot radius below 5 um"'),
      sh('os-optics-kit optimize spec.json'),
      sh('os-optics-kit case run final.json'),
    ],
    final: 'MOCK-FINAL: the delegated design is delivered.',
  },
  // The delegating lead with no Kit design commands (the real-Kit variant): stand-in evaluate.py branches only.
  'team-delegate-final-evaluate': {
    steps: [
      sh(`${PYTHON} scripts/evaluate.py --branch a`),
      sh(`${PYTHON} scripts/evaluate.py --branch b`),
      helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-quick]`, { agent_preset: 'os-optics-commander' }),
      sh(`${PYTHON} scripts/evaluate.py --branch c`),
      sh(`${PYTHON} scripts/evaluate.py --branch d`),
    ],
    final: 'MOCK-FINAL: the delegated evaluated design is delivered.',
  },
  // The same lead after its own recorded decision to go on without reviews (`team ledger add strategy`).
  'team-delegate-final-opt-out': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
      helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-quick]`, { agent_preset: 'os-optics-commander' }),
      sh('os-optics-kit team ledger add strategy "one commander owns the relay; no reviews"'),
      sh('os-optics-kit optimize spec.json'),
    ],
    final: 'MOCK-FINAL: the delegated design is delivered alone, as recorded.',
  },
  // The same lead, whose answer already states the unreviewed scope (no delivery notice is due).
  'team-delegate-final-stated': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
      helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-quick]`, { agent_preset: 'os-optics-commander' }),
      sh('os-optics-kit team ledger add strategy "one commander owns the relay; no reviews"'),
      sh('os-optics-kit optimize spec.json'),
    ],
    final: 'MOCK-FINAL: the delegated design is delivered alone, as recorded; it was not independently reviewed.',
  },
  // The same lead, but the user stops the turn while its last step is slow.
  'team-delegate-cancel': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
      helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-quick]`, { agent_preset: 'os-optics-commander' }),
      sh('os-optics-kit optimize spec.json'),
      { ...sh('os-optics-kit case run final.json'), delayMs: 30_000 },
    ],
    final: 'MOCK-FINAL: the cancelled design is delivered.',
  },
  // Host-started reviewers of a workspace's second and third Kit review (the Kit shim names the script by review id).
  'host-review-r2': {
    steps: [sh('os-optics-kit team review submit R2 --stage initial judgement.md')],
    final: 'MOCK-FINAL: host-started review R2: initial judgement submitted.',
  },
  'host-review-r3': {
    steps: [sh('os-optics-kit team review submit R3 --stage initial judgement.md')],
    final: 'MOCK-FINAL: host-started review R3: initial judgement submitted.',
  },
  'team-simple': {
    steps: [sh('os-optics-kit case run lens.json'), sh(`${PYTHON} scripts/outcome.py write --review NOT_REQUIRED`)],
    final: 'MOCK-FINAL: the simple design is delivered.',
  },
  'team-opt-out': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
      sh('os-optics-kit team ledger add strategy "two small routes; continue alone"'),
      sh('os-optics-kit tolerance run.json'),
      sh(`${PYTHON} scripts/outcome.py write --review NOT_REQUIRED`),
    ],
    final: 'MOCK-FINAL: delivered alone, as recorded.',
  },
  'team-delegate': {
    steps: [
      sh('os-optics-kit team init --text "relay design"'),
      helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-slow]`, { agent_preset: 'os-optics-commander' }),
      helper('commander-2', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-slow]`, { agent_preset: 'os-optics-commander' }),
      sh('os-optics-kit team review start optical'),
      { tool: 'subagent_fork', args: { description: 'Review by fork', name: 'review-fork', prompt: `${REVIEW_BRIEF} [os-optics-mock-team:staff-review]` } },
      helper('review-bare', `${REVIEW_BRIEF} [os-optics-mock-team:staff-review]`),
      helper('reviewer', `${REVIEW_BRIEF} [os-optics-mock-team:staff-review]`, { agent_preset: 'os-optics-staff' }),
    ],
    final: 'MOCK-FINAL: the team is working.',
  },
  'commander-slow': {
    steps: [{ ...sh('os-optics-kit node show --project lens.json'), delayMs: 8000 }],
    final: 'MOCK-FINAL: commander finished the relay task.',
  },
  'commander-quick': {
    steps: [sh('os-optics-kit node show --project lens.json')],
    final: 'MOCK-FINAL: commander reported on the relay task.',
  },
  'staff-review': {
    steps: [
      { tool: 'read', args: { file_path: '.os-optics/team/journal.jsonl' } },
      sh('os-optics-kit team review submit R1 --stage initial judgement.md'),
      { tool: 'read', args: { file_path: '.os-optics/team/journal.jsonl' } },
    ],
    final: 'MOCK-FINAL: review R1 initial judgement submitted.',
  },
  'team-restart-1': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
      helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-quick]`, { agent_preset: 'os-optics-commander' }),
    ],
    final: 'MOCK-FINAL: the commander is on the relay task.',
  },
  'team-restart-2': {
    steps: [
      helper('commander-again', `${COMMANDER_BRIEF} [os-optics-mock-team:commander-quick]`, { agent_preset: 'os-optics-commander' }),
      { tool: 'send_message', args: { agent: 'commander', message: 'Continue the relay task after the restart.' } },
      sh('os-optics-kit tolerance run.json'),
      // It delivers through the outcome (the review check's path), so its answer needs no delivery check.
      sh(`${PYTHON} scripts/outcome.py write --review UNREVIEWED`),
    ],
    final: 'MOCK-FINAL: resumed the commander after the restart.',
  },
  'team-directed-restart-1': {
    steps: [
      sh('os-optics-kit node commit --branch a -m "first route"'),
      sh('os-optics-kit node commit --branch b -m "second route"'),
    ],
    final: 'MOCK-FINAL: two routes are open.',
  },
  'team-directed-restart-2': {
    steps: [sh('os-optics-kit status')],
    final: 'MOCK-FINAL: the status after the restart.',
  },
  'team-child-fails': {
    steps: [helper('commander', `${COMMANDER_BRIEF} [os-optics-mock-team:helper-fails]`, { agent_preset: 'os-optics-commander' })],
    final: 'MOCK-FINAL: the lead noted the helper outcome.',
  },
  'helper-fails': { steps: [], http: 500, final: 'unused' },
})

/** The scripted answer for a request whose user messages carry a script marker, else undefined. */
export function classifyScript(messages, lastRole, toolResult) {
  let at = -1
  let name = null
  messages.forEach((m, i) => {
    if (m?.role !== 'user') return
    const hit = TEAM_SCRIPT_MARKER.exec(promptText(m))
    if (hit) { at = i; name = hit[1].toLowerCase() }
  })
  if (at < 0) return undefined
  const scenario = `script:${name}`
  if (!Object.hasOwn(SCRIPTS, name)) {
    return { classification: 'unexpected', scenario, lastRole, toolResult, text: `MOCK-UNEXPECTED: unknown script ${name}.` }
  }
  const script = SCRIPTS[name]
  if (script.http !== undefined) return { classification: 'http-error', scenario, status: script.http, lastRole, toolResult }
  // Each step is made once: a design write runs in the design's working folder the runtime chose, with no retry.
  const done = messages.slice(at + 1)
    .filter(m => m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0).length
  const step = script.steps[done]
  if (step === undefined) return { classification: 'final', scenario, text: script.final, lastRole, toolResult, delayMs: 0, finish: 'stop' }
  return { classification: 'tool-call', scenario, toolName: step.tool, toolArgs: step.args, lastRole, toolResult, delayMs: step.delayMs ?? 0 }
}

function contentText(c) {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map(p => (typeof p === 'string' ? p : (p?.text ?? ''))).join('')
  return ''
}

/**
 * Classify one parsed chat-completions body. Exported for unit tests.
 * @returns {{ classification: 'title'|'tool-call'|'final'|'unexpected', scenario: string|null, toolName?: string, text?: string, lastRole: string|null, toolResult: string|null }}
 */
export function classify(body, held) {
  const messages = Array.isArray(body?.messages) ? body.messages : null
  if (!messages || messages.length === 0) {
    return { classification: 'unexpected', scenario: null, text: 'MOCK-UNEXPECTED: request had no messages.', lastRole: null, toolResult: null }
  }
  const last = messages[messages.length - 1]
  const lastRole = typeof last?.role === 'string' ? last.role : null
  const toolResult = lastRole === 'tool' ? contentText(last.content) : null
  const system = messages.filter(m => m?.role === 'system' || m?.role === 'developer').map(m => contentText(m.content)).join('\n')
  if (/concise title/i.test(system)) return { classification: 'title', scenario: null, text: TITLE_TEXT, lastRole, toolResult }
  const scripted = classifyScript(messages, lastRole, toolResult)
  if (scripted !== undefined) return scripted

  const script = heldScript(messages, held) ?? scriptOf(messages)
  if (script === null) return { classification: 'unexpected', scenario: 'script', text: 'MOCK-UNEXPECTED: unreadable script.', lastRole, toolResult }
  if (script !== undefined) {
    const done = messages.slice(script.at + 1).filter(m => m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0).length
    const step = script.repeat === true ? Math.min(done, script.steps.length - 1) : done
    const calls = script.steps[step]
    if (calls?.[0]?.http !== undefined) return { classification: 'http-error', scenario: 'script', status: calls[0].http, message: calls[0].message, lastRole, toolResult }
    if (calls?.[0]?.raw !== undefined) return { classification: 'raw', scenario: 'script', raw: calls[0].raw, lastRole, toolResult }
    if (Array.isArray(calls) && calls.length > 0) {
      // A step whose first call carries `delayMs` is answered that much later (the model "thinks" meanwhile).
      const delayMs = Math.min(MAX_DELAY_MS, Number(calls[0].delayMs) > 0 ? Number(calls[0].delayMs) : 0)
      return { classification: 'tool-call', scenario: 'script', toolName: calls[0].tool, toolArgs: calls[0].args,
               calls: calls.map(c => ({ name: c.tool, args: c.args ?? {} })), lastRole, toolResult, delayMs }
    }
    if (script.thenHttp !== undefined && messages.slice(script.at + 1).some(m => m?.role === 'assistant' && contentText(m.content) === script.final)) {
      return { classification: 'http-error', scenario: 'script', status: script.thenHttp, lastRole, toolResult }
    }
    return { classification: 'final', scenario: 'script', text: script.final ?? 'MOCK-FINAL: script done.', lastRole, toolResult, delayMs: 0, finish: 'stop',
             ...(script.overflow === true ? { overflow: true } : {}) }
  }

  let scenario = DEFAULT_SCENARIO
  let unknownScenario = null
  for (const m of messages) {
    if (m?.role !== 'user') continue
    const hit = MARKER.exec(promptText(m))
    if (hit) {
      const name = hit[1].toLowerCase()
      if (Object.hasOwn(SCENARIOS, name)) scenario = name
      else unknownScenario = name
      break
    }
  }
  if (unknownScenario !== null) {
    return {
      classification: 'unexpected', scenario: unknownScenario, lastRole, toolResult,
      text: `MOCK-UNEXPECTED: unknown scenario ${unknownScenario}.`,
    }
  }
  const s = SCENARIOS[scenario]
  if (s.http !== undefined) return { classification: 'http-error', scenario, status: s.http, lastRole, toolResult }
  // `split`: the first reply is the update alone (no tool call).
  if (s.split === true && !messages.some(m => m?.role === 'assistant')) {
    return { classification: 'final', scenario, text: s.update, lastRole, toolResult, delayMs: 0, finish: 'stop' }
  }
  // `once`: after its first tool result the scenario only answers, so a later turn (a helper's completion notice)
  // does not start the tool again.
  if (lastRole === 'tool' || s.noTool === true || (s.once === true && messages.some(m => m?.role === 'tool'))) {
    let delayMs = 0
    let tag = null
    for (const m of messages) {
      if (m?.role !== 'user') continue
      const text = contentText(m.content)
      const d = DELAY_MARKER.exec(text)
      const t = TAG_MARKER.exec(text)
      if (d || t) {
        if (d) delayMs = Math.min(MAX_DELAY_MS, Number(d[1]))
        if (t) tag = t[1].toLowerCase()
        break
      }
    }
    const text = tag === null ? s.final : `${s.final} [task ${tag}]`
    return { classification: 'final', scenario, text, lastRole, toolResult, delayMs, finish: s.finish ?? 'stop' }
  }
  return {
    classification: 'tool-call', scenario, toolName: s.tool, toolArgs: s.args, lastRole, toolResult,
    ...(s.update === undefined || s.split === true ? {} : { update: s.update }),
  }
}

/** The first words of the progress-update guidance (src/progress-updates.ts UPSTREAM_TEXT). */
export const PROGRESS_SENTENCE = 'Send the user a 1–2 sentence update before starting'
/** The start of the OS Optics sentence that follows it (src/progress-updates.ts CONTINUE_TEXT). */
export const CONTINUE_SENTENCE = 'Put each update in the same reply as the tool call'
/** A line a test may put in the workspace's AGENTS.md, to count how often the workspace instructions reach a request. */
export const WORKSPACE_MARKER = 'OS-OPTICS-MOCK-WORKSPACE-INSTRUCTIONS'

/**
 * The requirement binding's session context (src/design-binding.ts `folderContextText`), as a request carries it: what
 * the agent was last told about its requirement before this request.
 */
const REQUIREMENT_CONTEXT = [
  [/This conversation has no requirement yet\. Requirements of this workspace \((\d+)\):/g, hit => `list:${hit[1]}`],
  [/This conversation has no requirement yet, and this workspace has none\./g, () => 'none'],
  [/Requirement: (d-[0-9a-f]{12}) \("[^\n]*?"\), solution ([a-z0-9._-]+)\. Working folder: /g, hit => `${hit[1]}/${hit[2]}`],
]

/** The last such statement in `text` (`none`, `list:<n>` or `<requirement id>/<solution>`), or null. */
function requirementContext(text) {
  let last = { at: -1, value: null }
  for (const [pattern, value] of REQUIREMENT_CONTEXT) {
    for (const hit of text.matchAll(pattern)) if (hit.index > last.at) last = { at: hit.index, value: value(hit) }
  }
  return last.value
}

/**
 * Prompt facts of one chat request, logged with it: how often the progress guidance occurs in the system text and
 * where (against the persona and the plan-mode section), how many system messages there are, how often the
 * workspace marker occurs in the whole request, and the first user message that carries a scenario marker.
 */
export function systemFacts(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const systemMessages = messages.filter(m => m?.role === 'system' || m?.role === 'developer')
  const system = systemMessages.map(m => contentText(m.content)).join('\n')
  const all = messages.map(m => contentText(m?.content)).join('\n')
  return {
    osRole: system.match(/You are (?:the |a |an )?(lead|temporary staff|tactical commander|secretary) (?:on|of) an OS Optics optical design team/i)?.[1] ?? null,
    trial: system.match(/OS Optics FAREMA assignment ([a-f0-9]{64})/)?.[1] ?? null,
    progressCount: system.split(PROGRESS_SENTENCE).length - 1,
    progressAt: system.indexOf(PROGRESS_SENTENCE),
    continueCount: system.split(CONTINUE_SENTENCE).length - 1,
    continueAt: system.indexOf(CONTINUE_SENTENCE),
    personaAt: system.search(/powered by the .* model/),
    planAt: system.indexOf('The following instructions apply only while plan mode is active'),
    systemMessages: systemMessages.length,
    workspaceInstructions: all.split(WORKSPACE_MARKER).length - 1,
    requirementContext: requirementContext(all),
    requirementContextRole: messages.findLast(m => REQUIREMENT_CONTEXT.some(([pattern]) => pattern.test(contentText(m?.content))))?.role ?? null,
    brief: contentText(messages.find(m => m?.role === 'user' && MARKER.test(contentText(m.content)))?.content).slice(0, 200),
  }
}

/**
 * Scripted endpoint behaviours under `/probe/<name>/v1`, one per failure class the connection test explains.
 * `models`: whether GET /models lists the mock model; `chat`: the chat-completions answer.
 */
export const PROBES = Object.freeze({
  ok: { models: true, chat: 'tool' },
  auth: { http: 401, body: { error: { message: 'Incorrect API key provided: os-opt************mock.', type: 'invalid_request_error', code: 'invalid_api_key' } } },
  nomodel: { models: false, chat: 'model-404' },
  notools: { models: true, chat: 'text' },
  toolsrefused: { models: true, chat: 'tools-400' },
  webpage: { page: true },
  // vLLM with a short `--max-model-len`: the check's tiny request fits, a conversation's first message does not.
  smallcontext: { models: true, chat: 'tool', context: 4096 },
  ratelimit: { models: true, chat: 'rate-limit' },
  'server-error': { models: true, chat: 'server-error' },
})
const SLOW_PROBE = /^slow-(\d{1,6})$/

/** `{ name, rest }` for a `/probe/<name>/...` path, else undefined. */
export function probeOf(path) {
  const m = /^\/probe\/([a-z0-9-]+)(\/.*)$/.exec(path)
  return m === null ? undefined : { name: m[1], rest: m[2] }
}

const created = 1700000000
function chunk(id, delta, finish = null) {
  return { id, object: 'chat.completion.chunk', created, model: MOCK_MODEL_ID, choices: [{ index: 0, delta, finish_reason: finish }] }
}
function usageChunk(id) {
  return { id, object: 'chat.completion.chunk', created, model: MOCK_MODEL_ID, choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }
}
function textFrames(id, text, finish = 'stop') {
  return [chunk(id, { role: 'assistant', content: '' }), chunk(id, { content: text }), chunk(id, {}, finish), usageChunk(id)]
}
function toolFrames(id, callId, name, args, update) {
  // An update streams as reply text before the tool call, in the same reply.
  const lead = update === undefined ? [] : [chunk(id, { role: 'assistant', content: '' }), chunk(id, { content: update })]
  return [
    ...lead,
    chunk(id, { ...(update === undefined ? { role: 'assistant', content: null } : {}), tool_calls: [{ index: 0, id: callId, type: 'function', function: { name, arguments: '' } }] }),
    chunk(id, { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }),
    chunk(id, {}, 'tool_calls'),
    usageChunk(id),
  ]
}
/** One assistant message with several tool calls (one agent step). */
function multiToolFrames(id, callIdPrefix, calls) {
  const frames = [chunk(id, { role: 'assistant', content: null })]
  calls.forEach((call, index) => {
    frames.push(chunk(id, { tool_calls: [{ index, id: `${callIdPrefix}_${index}`, type: 'function', function: { name: call.name, arguments: '' } }] }))
    frames.push(chunk(id, { tool_calls: [{ index, function: { arguments: JSON.stringify(call.args) } }] }))
  })
  frames.push(chunk(id, {}, 'tool_calls'), usageChunk(id))
  return frames
}
/**
 * An answer in the parts a script names: `reasoning`, `text`, `calls` with their `arguments` as the text the model wrote,
 * the `finish` reason (null: none comes), `usage: false` for a server that counts nothing.
 */
function rawFrames(id, { reasoning, text, calls = [], finish = calls.length > 0 ? 'tool_calls' : 'stop', usage }) {
  return [
    chunk(id, { role: 'assistant', content: null }),
    ...(reasoning === undefined ? [] : [chunk(id, { reasoning_content: reasoning })]),
    ...(text === undefined ? [] : [chunk(id, { content: text })]),
    ...calls.map((call, index) => chunk(id, { tool_calls: [{ index, id: `${id}_${index}`, type: 'function', function: { name: call.name, arguments: call.arguments } }] })),
    ...(finish === null ? [] : [chunk(id, {}, finish)]),
    ...(usage === false ? [] : [{ ...usageChunk(id), ...(usage === undefined ? {} : { usage }) }]),
  ]
}
function writeSse(res, frames) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

/** Answer one `/probe/<name>/...` request (see PROBES). */
async function answerProbe(probe, req, res, chunks, n, base, record) {
  const slow = SLOW_PROBE.exec(probe.name)
  const spec = slow !== null ? { models: true, chat: 'tool', delayMs: Math.min(MAX_DELAY_MS, Number(slow[1])) } : PROBES[probe.name]
  let body
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = undefined }
  const toolNames = Array.isArray(body?.tools) ? body.tools.map(t => t?.function?.name ?? t?.name).filter(x => typeof x === 'string') : []
  record({ ...base, classification: 'probe', probe: probe.name, scenario: null, toolNames, lastRole: null, toolResult: null, model: body?.model ?? null })
  if (spec === undefined) { sendJson(res, 404, { error: { message: `os-optics mock: no probe ${probe.name}`, type: 'not_found' } }); return }
  if (spec.delayMs !== undefined) {
    await new Promise(resolve => { setTimeout(resolve, spec.delayMs) })
    if (res.destroyed || res.writableEnded) return
  }
  if (spec.page) { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!DOCTYPE html><title>Not a model API</title>'); return }
  if (spec.http !== undefined) { sendJson(res, spec.http, spec.body); return }
  if (req.method === 'GET' && /\/models$/.test(probe.rest)) {
    const data = spec.models ? [{ id: MOCK_MODEL_ID, object: 'model', owned_by: 'os-optics-mock', ...(spec.context === undefined ? {} : { max_model_len: spec.context }) }] : [{ id: 'some-other-model', object: 'model', owned_by: 'os-optics-mock' }]
    sendJson(res, 200, { object: 'list', data })
    return
  }
  if (req.method !== 'POST' || !/\/chat\/completions$/.test(probe.rest)) { sendJson(res, 404, { error: { message: 'os-optics mock: no route', type: 'not_found' } }); return }
  // About four characters a token: close enough to tell the check's request from a conversation's.
  if (spec.context !== undefined && Buffer.concat(chunks).length / 4 > spec.context) {
    sendJson(res, 400, { error: { message: `This model's maximum context length is ${spec.context} tokens. Please reduce the length of the messages.`, type: 'BadRequestError', code: 400 } })
    return
  }
  const id = `chatcmpl-os-optics-probe-${n}`
  switch (spec.chat) {
    case 'model-404':
      sendJson(res, 404, { error: { message: `The model \`${body?.model ?? ''}\` does not exist or you do not have access to it.`, type: 'invalid_request_error', code: 'model_not_found' } })
      return
    case 'tools-400':
      sendJson(res, 400, { error: { message: `registry.ollama.ai/library/${body?.model ?? ''} does not support tools`, type: 'api_error', param: null, code: null } })
      return
    case 'rate-limit':
      sendJson(res, 429, { error: { message: 'Rate limit reached for requests', type: 'requests', code: 'rate_limit_exceeded' } }, { 'retry-after': '1' })
      return
    case 'server-error':
      sendJson(res, 500, { error: { message: 'os-optics mock: scripted HTTP 500', type: 'server_error' } })
      return
    case 'text':
      writeSse(res, textFrames(id, 'MOCK-PROBE: I cannot call tools.'))
      return
    default:
      writeSse(res, toolFrames(id, `call_os_optics_probe_${n}`, toolNames[0] ?? 'os_optics_connection_check', { ok: true }))
  }
}

function redactAuthorization(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  return `<redacted len ${value.length}>`
}

/**
 * Start the mock on 127.0.0.1 with an OS-assigned port.
 * @param {{ logFile?: string }} [options] - JSONL request log (one line per request); omitted = memory only.
 * @returns {Promise<{ origin: string, port: number, baseURL: string, stop(): Promise<void>, requests(): object[], bodies(): object[], release(tag: string): void, script(scripts: object): void }>}
 */
export async function startMockModel({ logFile } = {}) {
  if (logFile) mkdirSync(dirname(logFile), { recursive: true })
  const entries = []
  let seq = 0
  const record = (entry) => {
    entries.push(entry)
    if (logFile) appendFileSync(logFile, JSON.stringify(entry) + '\n')
  }

  let overflowed = false
  let held
  let failures = 0
  /** The context the server runs the model with (`limitContext`). */
  let limit
  /** The outages now, by a text in the user messages of the conversations they are for ('' for all). */
  const outages = new Map()
  const bodies = []
  /** The delayed answers that are not given yet. */
  const waiting = new Set()
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', d => chunks.push(d))
    req.on('end', async () => {
      const n = ++seq
      const path = (req.url ?? '').replace(/\?.*$/, '')
      const base = { seq: n, time: new Date().toISOString(), method: req.method, path, authorization: redactAuthorization(req.headers.authorization) }
      const probe = probeOf(path)
      if (probe !== undefined) {
        await answerProbe(probe, req, res, chunks, n, base, record)
        return
      }
      const slow = /^\/slow\/(\d{1,5})$/.exec(path)
      if (req.method === 'GET' && slow !== null) {
        const start = Date.now()
        await new Promise(resolve => { setTimeout(resolve, Math.min(MAX_DELAY_MS, Number(slow[1]))) })
        record({ ...base, classification: 'slow', scenario: null, toolNames: [], lastRole: null, toolResult: null, start, end: Date.now() })
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end(`slow ${slow[1]} done`)
        return
      }
      if (req.method === 'GET' && /\/models$/.test(path)) {
        record({ ...base, classification: 'models', scenario: null, toolNames: [], lastRole: null, toolResult: null })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ object: 'list', data: [{ id: MOCK_MODEL_ID, object: 'model', owned_by: 'os-optics-mock' }] }))
        return
      }
      if (req.method === 'POST' && /\/chat\/completions$/.test(path)) {
        let body
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { body = undefined }
        const toolNames = Array.isArray(body?.tools) ? body.tools.map(t => t?.function?.name ?? t?.name).filter(x => typeof x === 'string') : []
        bodies.push(body)
        const tokens = Math.ceil(Buffer.concat(chunks).length / 4)
        if (limit !== undefined && tokens > limit.tokens) {
          record({ ...base, classification: 'overflow', scenario: null, toolNames, lastRole: null, toolResult: null, status: 400, tokens })
          sendJson(res, 400, { error: { message: limit.message, type: 'BadRequestError', code: 400 } })
          return
        }
        const summary = limit !== undefined && /CONTEXT CHECKPOINT COMPACTION/.test(contentText(body?.messages?.at(-1)?.content))
        const c = summary ? { classification: 'raw', scenario: 'summary', raw: { text: 'MOCK-SUMMARY: the work goes on.' }, lastRole: 'user', toolResult: null }
          : classify(body, held)
        const outage = [...outages].find(([only]) => body?.messages?.some(m => m?.role === 'user' && contentText(m.content).includes(only)))
        if (outage !== undefined) {
          const { status = 503, message = 'os-optics mock: the model is away', headers = {}, partial } = outage[1]
          record({ ...base, classification: 'outage', scenario: c.scenario, toolNames, lastRole: c.lastRole, toolResult: c.toolResult, status, outage: outage[0], at: Date.now() })
          if (partial !== undefined) {
            // The answer starts, and the connection is lost.
            res.writeHead(200, { 'content-type': 'text/event-stream' })
            res.write(`data: ${JSON.stringify(textFrames(`chatcmpl-os-optics-${n}`, partial)[0])}\n\n`)
            setTimeout(() => { res.destroy() }, 200)
            return
          }
          sendJson(res, status, { error: { message, type: 'server_error' } }, headers)
          return
        }
        if (failures > 0 && REVIEW_PROMPT.test(contentText(body?.messages?.find(m => m?.role === 'user')?.content))) {
          failures--
          record({ ...base, classification: 'http-error', scenario: 'script', toolNames, lastRole: c.lastRole, toolResult: c.toolResult, status: 500 })
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'os-optics mock: scripted failure', type: 'server_error' } }))
          return
        }
        const id = `chatcmpl-os-optics-${n}`
        if (c.overflow && !overflowed) {
          overflowed = true
          record({ ...base, classification: 'overflow', scenario: c.scenario, toolNames, lastRole: c.lastRole, toolResult: c.toolResult, status: 400 })
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: "This model's maximum context length is 128000 tokens.", type: 'invalid_request_error', code: 'context_length_exceeded' } }))
          return
        }
        if (c.classification === 'http-error') {
          record({ ...base, classification: c.classification, scenario: c.scenario, toolNames, lastRole: c.lastRole, toolResult: c.toolResult, status: c.status })
          res.writeHead(c.status, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: c.message ?? `os-optics mock: scripted HTTP ${c.status}`, type: 'server_error' } }))
          return
        }
        const parts = c.classification === 'raw' ? rawFrames(id, c.raw) : c.classification === 'tool-call'
          ? (c.calls !== undefined ? multiToolFrames(id, `call_os_optics_${n}`, c.calls) : toolFrames(id, `call_os_optics_${n}`, c.toolName, c.toolArgs, c.update))
          : textFrames(id, c.text, c.finish)
        const frames = limit === undefined ? parts
          : parts.map(part => (part.usage === undefined ? part : { ...part, usage: { prompt_tokens: tokens, completion_tokens: 10, total_tokens: tokens + 10 } }))
        record({
          ...base, classification: c.classification, scenario: c.scenario, toolNames, lastRole: c.lastRole,
          toolResult: c.toolResult, stream: body?.stream ?? null, model: body?.model ?? null,
          ...(body?.reasoning_effort === undefined ? {} : { effort: body.reasoning_effort }),
          ...(c.classification === 'tool-call' ? { toolCall: c.toolName } : { text: c.text }),
          ...(c.calls !== undefined ? { toolCalls: c.calls.map(call => call.name) } : {}),
          ...(c.update === undefined ? {} : { update: c.update }),
          ...systemFacts(body),
          ...(c.delayMs > 0 ? { delayMs: c.delayMs } : {}),
        })
        if (body?.stream === false) {
          // Non-streaming caller (never observed from dsh): answer the same decision as a whole completion.
          const message = c.classification === 'tool-call'
            ? { role: 'assistant', content: c.update ?? null, tool_calls: [{ id: `call_os_optics_${n}`, type: 'function', function: { name: c.toolName, arguments: JSON.stringify(c.toolArgs) } }] }
            : { role: 'assistant', content: c.text }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ id, object: 'chat.completion', created, model: MOCK_MODEL_ID,
            choices: [{ index: 0, message, finish_reason: c.classification === 'tool-call' ? 'tool_calls' : 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }))
          return
        }
        if (c.delayMs > 0) {
          await new Promise(resolve => {
            const done = () => { clearTimeout(timer); waiting.delete(answer); resolve() }
            const answer = { tag: /\[task ([a-z0-9-]+)\]/i.exec(c.text ?? '')?.[1], done }
            const timer = setTimeout(done, c.delayMs)
            waiting.add(answer)
            res.once('close', done) // nobody waits for the answer any more
          })
        }
        if (res.destroyed || res.writableEnded) return
        writeSse(res, frames)
        return
      }
      record({ ...base, classification: 'unexpected', scenario: null, toolNames: [], lastRole: null, toolResult: null })
      // Deterministic answer for an unexpected route: a 404 OpenAI-style error.
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `os-optics mock: no route ${req.method} ${path}`, type: 'not_found' } }))
    })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  const { port } = server.address()
  const origin = `http://127.0.0.1:${port}`
  let stopped
  return {
    origin,
    port,
    baseURL: `${origin}/v1`,
    requests: () => entries.slice(),
    /** Every chat request body, as it arrived. */
    bodies: () => bodies.slice(),
    /** Give the delayed final answers tagged `tag` now, so a test need not guess how long its checks take. */
    release(tag) { for (const answer of [...waiting]) if (answer.tag === tag) answer.done() },
    /**
     * While `on`, chat requests are answered 503, as by a model server that went away in the middle of the work. `only`:
     * those of the conversations with this text in a user message. `status`, `message` and `headers` change the
     * answer; with `partial` the answer starts with that text and the connection is lost. Off without `only` ends all.
     */
    outage(on, { only = '', ...answer } = {}) {
      if (on) outages.set(only, answer)
      else if (only === '') outages.clear()
      else outages.delete(only)
    },
    /**
     * Run the model with a context of `tokens` (four bytes of a request each) from now on: a longer request is refused with
     * `message`, a shorter one is counted, and a request for a summary of the conversation gets one.
     */
    limitContext(tokens, message) { limit = tokens === undefined ? undefined : { tokens, message } },
    /** Scripts by conversation (`heldScript`). `reviewerFailures`: how many requests of reviewers fail first. */
    script({ reviewerFailures = 0, ...scripts }) { held = scripts; failures = reviewerFailures },
    stop() {
      stopped ??= new Promise(resolve => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
      return stopped
    },
  }
}

function argValue(argv, name) {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2)
  const logFile = argValue(argv, '--log')
  const portFile = argValue(argv, '--port-file')
  const mock = await startMockModel({ logFile })
  if (portFile) {
    mkdirSync(dirname(portFile), { recursive: true })
    writeFileSync(`${portFile}.tmp`, String(mock.port))
    renameSync(`${portFile}.tmp`, portFile)
  }
  console.log(`os-optics mock model: ${mock.baseURL}`)
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { mock.stop().then(() => process.exit(0)) })
}
