/** The model tools of a managed run. Each checks nothing itself: the controller decides, reports and acts. */
import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { insideFolder, realExisting } from '../design-binding.ts'
import { canonicalDigest, canonicalJson, sha256 } from './canonical.ts'
import { JOB_KINDS, READING_UNITS, RECORD_PARTS, RunControlError } from './contract.ts'
import type { Capabilities } from './capabilities.ts'
import { launched } from './shell-rules.ts'
import type { JobInput, JobTicket, RunController } from './controller.ts'

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
const say = async (value: object | Promise<object>): Promise<string> => JSON.stringify(await value)
const caller = (exec: { readonly agent?: Agent }): string => {
  if (exec.agent === undefined) throw new RunControlError('NOT_A_MEMBER', 'This tool works for an agent of the team.')
  return exec.agent.id
}

/** Tools by who may see them. The controller still refuses a call by anybody else. */
export function toolNames(rights: Capabilities, metered: boolean): { owner: string[]; member: string[]; secretary: string[]; reviewer: string[] } {
  const jobs = metered ? ['numerical_job'] : []
  const team = ['team_status', ...(rights.delegate && rights.sharedHistory ? ['team_history'] : [])]
  return {
    owner: [...(rights.ownerExecutes ? jobs : []), ...team, ...(rights.delegate ? ['team_delegate'] : []), ...(rights.replace ? ['team_replace'] : []),
      ...(rights.reorganize ? ['team_reorganize'] : []), ...(rights.reviews.length > 0 ? ['team_review'] : [])],
    member: [...jobs, ...team, 'team_finish_task'],
    secretary: [...team, 'team_record', 'team_finish_task'],
    reviewer: ['review_submit'],
  }
}

/** Whether `path` names a regular file of the folder. A link that leads out of it does not. */
function isInput(cwd: string, path: string): boolean {
  if (!insideFolder(cwd, path) || !insideFolder(realExisting(cwd), realExisting(path))) return false
  try { return statSync(path).isFile() } catch { return false }
}

/** Whether a file holds a native project. */
function isProject(path: string, data: Buffer): boolean {
  if (!path.endsWith('.json') || data.length > 16 * 1024 * 1024) return false
  try { return Object.hasOwn(JSON.parse(data.toString('utf8')), 'components') } catch { return false }
}

/**
 * What a job reads and the digest that covers it, by the rule of `NumericalRequest`. A command word that names a file of the
 * folder counts as an input, so a program the agent wrote is covered without being declared.
 */
export async function jobInputs(command: readonly string[], declared: readonly string[], cwd: string):
    Promise<Pick<JobInput, 'input_sha256' | 'input_document' | 'inputs'> & { designs: string[] }> {
  const stray = declared.find(name => !isInput(cwd, resolve(cwd, name)))
  if (stray !== undefined) throw new RunControlError('JOB_INVALID', `Input ${JSON.stringify(stray)} is not a file in your working folder.`)
  const inputs = [...new Set([...declared, ...command].map(name => resolve(cwd, name)))].filter(path => isInput(cwd, path))
  const input_document = canonicalJson({ command, inputs: inputs.map(path => relative(cwd, path).replaceAll('\\', '/')) })
  const digests = [sha256(input_document)]
  const designs: string[] = []
  for (const path of inputs) {
    const data = await readFile(path).catch(() => { throw new RunControlError('JOB_INVALID', `Cannot read input ${JSON.stringify(relative(cwd, path))}.`) })
    digests.push(sha256(data))
    if (isProject(path, data)) designs.push(digests.at(-1)!)
  }
  return { designs, input_document, inputs, input_sha256: digests.length === 1 ? digests[0]! : canonicalDigest(digests) }
}

/** What the tools need from the runtime. */
export interface ToolHost {
  folderOf(agent: Agent, signal: AbortSignal): Promise<string>
  /** The managed variables of a shell call. */
  environmentOf(exec: object): Readonly<Record<string, string>>
  /** The command inside the file sandbox of the agent's shell, if it has one. */
  confine(agent: Agent, argv: readonly string[], signal: AbortSignal): Promise<readonly string[]>
  /** The ticket a `numerical_job` got when it was allowed. */
  ticketOf(exec: object): JobTicket | undefined
}

/** How a program puts its results on record. A reviewer gets nothing else of them. */
const READINGS = 'To put results on record, for the team and its reviewers, print one JSON object and nothing else: '
  + '{"measurements": [{"quantity", "unit", "value", "field", "axis", "wavelength_nm"}], "conditions": {...}, "design": "FILE"}. '
  + `Quantities and units: ${Object.entries(READING_UNITS).map(([quantity, unit]) => `${quantity} ${unit}`).join(', ')}. The value is a number or null. `
  + 'field (0, 1, ...), axis (radial, perpendicular, x or y) and wavelength_nm are optional. conditions holds settings '
  + 'of the measurement as numbers, true or false, such as frequency_cyc_per_mm, temperature_c or pupil_samples, and nothing else is kept. design names the project file the readings belong to. It is needed when the program changed or created that design.'

export function teamTools(controller: RunController, host: ToolHost): ToolDefinition[] {
  const { moveTasks } = controller.rights
  return [
    defineTool({
      name: 'team_status', host: 'independent', isConcurrencySafe: () => true, output,
      description: 'Show the posts, the tasks and who holds them, model calls in flight, and the time and optical budget used.',
      parameters: {},
      execute: async (_args, exec) => say(controller.status(caller(exec))),
    }),
    defineTool({
      name: 'team_history', host: 'independent', isConcurrencySafe: () => true, output,
      description: 'Read the team\'s shared history: tasks, messages, reports, job readings and reviews, in order. A long one comes in parts.',
      parameters: { after: { type: 'integer', description: 'Only entries after this seq.' } },
      async execute(args, exec) {
        const page = controller.readHistory(caller(exec), args.after)
        const [last, end] = [page.at(-1)?.seq, controller.historyLength]
        return JSON.stringify(page) + (last === undefined || last === end ? '' : `\n[The history goes on to seq ${end}. Read on with after: ${last}.]`)
      },
    }),
    defineTool({
      name: 'team_delegate', host: 'independent', output,
      description: 'Give a post a task, or follow up on its unfinished task by using the same task_id. You can delegate as often as needed. '
        + 'The post keeps the task until it finishes it.',
      parameters: {
        post: { type: 'string', required: true, description: 'The post, as shown by team_status.' },
        task_id: { type: 'string', required: true, description: 'A short identifier you choose, for example focus-1.' },
        brief: { type: 'string', required: true, description: 'The goal, limits and relevant files.' },
      },
      execute: (args, exec) => controller.delegate(caller(exec), args, exec.signal),
    }),
    defineTool({
      name: 'team_replace', host: 'independent', output,
      description: 'Stop the instance on a post and put a fresh one there. The post keeps its unfinished tasks and spent budget.',
      parameters: {
        post: { type: 'string', required: true, description: 'The post to renew.' },
        handoff: { type: 'string', description: 'What the successor should know: evidence, failed methods and open questions.' },
      },
      execute: (args, exec) => controller.replace(caller(exec), args, exec.signal),
    }),
    defineTool({
      name: 'team_reorganize', host: 'independent', output,
      description: `Change the team: add a post, ${moveTasks ? 'dissolve one without unfinished tasks, or move an unfinished task to another post'
        : 'or dissolve one without unfinished tasks'}.`,
      parameters: {
        action: { type: 'string', required: true, enum: ['add-post', 'dissolve-post', ...(moveTasks ? ['move-task'] : [])], description: 'The change.' },
        post: { type: 'string', required: true, description: `The post to add or dissolve${moveTasks ? ', or the one that receives the task' : ''}.` },
        ...(moveTasks ? { task_id: { type: 'string', description: 'For move-task: the task.' } } : {}),
      },
      execute: (args, exec) => controller.reorganize(caller(exec), args as Parameters<RunController['reorganize']>[1], exec.signal),
    }),
    defineTool({
      name: 'team_finish_task', host: 'independent', output,
      description: 'Mark a task of your post as finished and record its result in the shared history.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'The task.' },
        result: { type: 'string', required: true, description: 'The result with its evidence and open questions.' },
      },
      execute: async (args, exec) => { await controller.whileOpen(exec.signal); return controller.finishTask(caller(exec), args) },
    }),
    defineTool({
      name: 'team_record', host: 'independent', output,
      description: 'Keep the team\'s record. Each part you give replaces the one before. Everybody can read it.',
      parameters: Object.fromEntries(RECORD_PARTS.map(part => [part, { type: 'string' as const, description: {
        brief: 'What the assignment asks for, with its limits.', decisions: 'The decisions so far, each with its reason and evidence.',
        open_items: 'What is unresolved: questions, doubts and missing evidence.' }[part] }])),
      execute: async (args, exec) => { await controller.whileOpen(exec.signal); return controller.keepRecord(caller(exec), args) },
    }),
    defineTool({
      name: 'team_review', host: 'independent', isConcurrencySafe: () => true, output,
      description: 'Ask for an independent read-only review and wait for it. Optical: a fresh reviewer reads the outcome and readings of every job and '
        + 'the technical history. Mission: a fresh reviewer first judges the original brief with those outcomes, readings, designs and conditions alone, then your rules, ranking and '
        + 'explanations. Reviews use the team\'s model calls. You decide what to do with the advice.',
      parameters: {
        kind: { type: 'string', required: true, enum: ['optical', 'mission'], description: 'The review.' },
        rules: { type: 'string', description: 'Mission only: the internal rules you apply.' },
        explanations: { type: 'string', description: 'Mission only: your explanation of the results.' },
        ranking: { type: 'array', items: { type: 'string' }, description: 'Mission only: every job that has readings, best first.' },
      },
      execute: async (args, exec) => say(controller.review(caller(exec), args, exec.signal)),
    }),
    defineTool({
      name: 'review_submit', host: 'independent', output,
      description: 'Seal your judgment on one stage. It cannot change afterwards.',
      parameters: {
        stage: { type: 'string', required: true, enum: ['initial', 'disclosure'], description: 'The stage you judge.' },
        verdict: { type: 'string', required: true, enum: ['accept', 'reject', 'unknown'], description: 'Your verdict.' },
        finding: { type: 'string', required: true, description: 'Your reasons, doubts, missing evidence and possible actions.' },
      },
      execute: async (args, exec) => controller.submit(caller(exec), args),
    }),
    defineTool({
      name: 'numerical_job', host: 'independent', isConcurrencySafe: () => true, output,
      description: 'Run one numerical program and wait for it: ray tracing, optimization, tolerancing, scripts and any other computation. '
        + 'Its CPU time counts against the team\'s optical budget, including failures. Call it several times in one step to run jobs in parallel. '
        + 'It runs in your working folder without a shell. The output is the JSON or text the program prints. '
        + READINGS,
      parameters: {
        kind: { type: 'string', required: true, enum: [...JOB_KINDS], description: 'What the program computes.' },
        command: { type: 'array', items: { type: 'string' }, required: true, description: 'The program and its arguments, one item each.' },
        inputs: { type: 'array', items: { type: 'string' }, description: 'Files in your working folder that the program reads. Files the command names count without being listed.' },
        task_id: { type: 'string', description: 'The unfinished task of your post this job serves. Needed when your post has several.' },
      },
      async execute(args, exec) {
        const actor = caller(exec)
        if (args.command.length === 0) throw controller.invalidJob(actor, new RunControlError('JOB_INVALID', 'The command is empty.'))
        // The mandate was fixed when the call was allowed. The team may have changed since.
        const ticket = host.ticketOf(exec)
        if (ticket === undefined) throw controller.invalidJob(actor, new RunControlError('JOB_INVALID', 'This job was never allowed.'))
        const cwd = await host.folderOf(exec.agent!, exec.signal)
        const { designs, ...input } = await jobInputs(args.command, args.inputs ?? [], cwd).catch((error: unknown) => { throw controller.invalidJob(actor, error) })
        const launch = await host.confine(exec.agent!, args.command, exec.signal)
        const { job, receipt, output: result, charged_us } = await controller.runJob(ticket, {
          kind: args.kind as typeof JOB_KINDS[number], argv: args.command, launch, cwd, environment: host.environmentOf(exec), ...input,
          source: { call: exec.callId ?? null, launched: launched(args.command), designs },
        }, exec.signal)
        return say({ job, status: receipt.status, ...(receipt.verified ? {} : { verified: false }), charged_us, ...(receipt.measurements === undefined ? {} : { readings: receipt.measurements }),
                     ...(result === undefined ? {} : { output: result }) })
      },
    }),
  ] as unknown as ToolDefinition[]
}
