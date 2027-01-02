/** A read-only supplement to the pinned runtime's list_agents rendering.
 * Leave DSH's validated structured value and its reservation policy intact. */
import { availableParallelism, loadavg } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-jobs'

function observe(read: () => number): number | null {
  try {
    const value = read()
    return Number.isFinite(value) && value >= 0 ? value : null
  } catch {
    return null
  }
}

export function resourceNote(running: number, limit: number, probes: {
  cpu: () => number
  memory: () => number
  load: () => number
  jobs: () => number
}): string {
  const snapshot = {
    remainingAgentSlots: Math.max(0, limit - running),
    estimatedProcessParallelism: observe(probes.cpu),
    availableProcessMemoryBytes: observe(probes.memory),
    hostLoadAverage1m: observe(probes.load),
    callerVisibleActiveBackgroundJobs: observe(probes.jobs),
  }
  return 'OS Optics execution host snapshot (excludes client and separate remote solvers, null means unknown): '
    + JSON.stringify(snapshot)
    + '. Host load may include other users. Heavy solver capacity is separate from agent slots. '
    + 'Check job sizes and explicit budgets. Provider concurrency and rate limits are unknown here.'
}

export function installTeamResources(ctx: Context): void {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const caller = exec.agent?.id
    if (exec.name !== 'list_agents' || caller === undefined || result.isError || decision.kind !== 'accept'
        || decision.value !== undefined || decision.content !== undefined) return decision
    const value = result.value as { running?: number; limit?: number } | null
    if (typeof value?.running !== 'number' || typeof value.limit !== 'number') return decision
    const text = resourceNote(value.running, value.limit, {
      cpu: availableParallelism,
      memory: () => process.availableMemory(),
      // Windows loadavg is always a synthetic zero.
      load: () => process.platform === 'win32' ? NaN : loadavg()[0]!,
      // Web and headless hosts do not require jobs. Read the optional service through Cordis.
      jobs: () => ctx.get('jobs')?.list(caller)
        .filter(job => !job.attached && (job.status === 'running' || job.status === 'stopping')).length ?? NaN,
    })
    return { ...decision, content: [...result.content, { type: 'text', text }] }
  })
}
