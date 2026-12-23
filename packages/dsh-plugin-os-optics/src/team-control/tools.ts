/** The model tools of a managed run. Each checks nothing itself: the controller decides, reports and acts. */
import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { canonicalDigest, sha256 } from './canonical.ts'
import { JOB_KINDS, RunControlError } from './contract.ts'
import type { Capabilities } from './capabilities.ts'
import type { RunController } from './controller.ts'

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
const say = async (value: object | Promise<object>): Promise<string> => JSON.stringify(await value)
const caller = (exec: { readonly agent?: Agent }): string => {
  if (exec.agent === undefined) throw new RunControlError('NOT_A_MEMBER', 'This tool works for an agent of the team.')
  return exec.agent.id
}

/** Tools by who may see them. The controller still refuses a call by anybody else. */
export function toolNames(rights: Capabilities, metered: boolean): { owner: string[]; member: string[]; reviewer: string[] } {
  const common = [...(metered ? ['numerical_job'] : []), 'team_status']
  const team = rights.delegate ? [...common, ...(rights.sharedHistory ? ['team_history'] : [])] : common
  return {
    owner: [...team, ...(rights.delegate ? ['team_delegate'] : []), ...(rights.replace ? ['team_replace'] : []),
      ...(rights.reorganize ? ['team_reorganize'] : []), ...(rights.reviews.length > 0 ? ['team_review'] : [])],
    member: [...team, 'team_finish_task'],
    reviewer: ['review_submit'],
  }
}

async function inputDigest(command: readonly string[], inputs: readonly string[], cwd: string): Promise<string> {
  const files = []
  for (const name of inputs) {
    const path = resolve(cwd, name)
    const local = relative(cwd, path)
    if (local === '' || local.startsWith('..') || isAbsolute(local)) {
      throw new RunControlError('JOB_INVALID', `Input ${JSON.stringify(name)} is not a file in your working folder.`)
    }
    const data = await readFile(path).catch(() => { throw new RunControlError('JOB_INVALID', `Cannot read input ${JSON.stringify(name)}.`) })
    files.push({ path: local.replaceAll('\\', '/'), sha256: sha256(data) })
  }
  return canonicalDigest({ command, files })
}

export function teamTools(controller: RunController, folderOf: (agent: Agent, signal: AbortSignal) => Promise<string>): ToolDefinition[] {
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
      description: 'Read the team\'s shared history: tasks, messages, reports, job readings and reviews, in order.',
      parameters: { after: { type: 'integer', description: 'Only entries after this seq.' } },
      execute: async (args, exec) => say(controller.readHistory(caller(exec), args.after)),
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
      execute: async (args, exec) => controller.finishTask(caller(exec), args),
    }),
    defineTool({
      name: 'team_review', host: 'independent', isConcurrencySafe: () => true, output,
      description: 'Ask for an independent read-only review and wait for it. Optical: a fresh reviewer reads the outcome and readings of every job and '
        + 'the technical history. Mission: a fresh reviewer first judges the original brief with those outcomes and readings alone, then your rules, ranking and '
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
        + 'It runs in your working folder without a shell.',
      parameters: {
        kind: { type: 'string', required: true, enum: [...JOB_KINDS], description: 'What the program computes.' },
        command: { type: 'array', items: { type: 'string' }, required: true, description: 'The program and its arguments, one item each.' },
        inputs: { type: 'array', items: { type: 'string' }, description: 'Files in your working folder that the program reads.' },
        task_id: { type: 'string', description: 'The unfinished task of your post this job serves. Needed when your post has several.' },
      },
      async execute(args, exec) {
        const actor = caller(exec)
        if (args.command.length === 0) throw controller.invalidJob(actor, new RunControlError('JOB_INVALID', 'The command is empty.'))
        const cwd = await folderOf(exec.agent!, exec.signal)
        const input_sha256 = await inputDigest(args.command, args.inputs ?? [], cwd)
          .catch((error: unknown) => { throw controller.invalidJob(actor, error) })
        const { job, receipt, output: result, charged_us } = await controller.runJob(actor, {
          kind: args.kind as typeof JOB_KINDS[number], argv: args.command, cwd, ...(args.task_id === undefined ? {} : { task_id: args.task_id }),
          input_sha256,
        }, exec.signal)
        return say({ job, status: receipt.status, ...(receipt.verified ? {} : { verified: false }), charged_us, ...(receipt.measurements === undefined ? {} : { readings: receipt.measurements }),
                     ...(result === undefined ? {} : { output: result }) })
      },
    }),
  ] as unknown as ToolDefinition[]
}
