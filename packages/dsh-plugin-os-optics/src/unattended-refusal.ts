/**
 * What an agent reads when the sandbox blocked it and nobody can approve wider access.
 *
 * OS Optics runs with the approval policy `never`: the runtime refuses every request for a wider sandbox mode without
 * asking anyone. Its texts are written for a runtime that asks. A blocked command ends with an invitation to retry with
 * `sandbox_permissions` ("the approval prompt asks the user"), and that retry then fails with "the user rejected
 * escalating this command ... so stop and explain". An unattended agent loses a step and may give up its work over a
 * decision no person made (os-optics-harness#7). In conversations with that policy both texts say what is true instead.
 * The same holds for a tool that needs approval for every call (`plugin_manager`, or one an installed plugin guards):
 * "the user rejected tool ...". The conversation shows a call's error as the agent reads it, so the person sees it too.
 */
import { isShellCall } from './design-binding.ts'

const HINT = '[sandbox: escalation available'
export const NO_WIDER_ACCESS = '[sandbox: nobody can approve wider access in this conversation, so do not ask for it. '
  + 'Write inside the working folder, or go on without this step and say so in your answer]'
export const NOBODY_ASKED = 'Nothing ran. Nobody was asked: approval prompts are off in this conversation, so a request for '
  + 'wider sandbox access is always refused. Run it without `sandbox_permissions` and write inside the working folder, or go '
  + 'on without this step and say so in your answer.'
/** For a call that asked for no wider sandbox itself: there is nothing to leave out, so it can only be left to the user. */
export const NOBODY_ASKED_TOOL = 'Nothing ran. Nobody was asked: this tool needs approval for each call, and approval prompts '
  + 'are off in this conversation, so it is always refused. Do not repeat the call. Go on without this step, and say in your '
  + 'answer what is left for the user to do.'

type Block = { type: string; text?: string; [key: string]: unknown }
type Decision = { kind: string; content?: Block[]; feedback?: Block[]; info?: { name: string; code: string }; [key: string]: unknown }
interface Execution { readonly name: string; readonly arguments: unknown; readonly agent?: { readonly session: unknown } }
interface Result {
  readonly isError: boolean
  readonly content: readonly Block[]
  readonly error?: { readonly info?: { readonly name?: string; readonly code?: string } }
}
export interface RefusalContext {
  inject(names: string[], callback: (ctx: {
    approval: { effectivePolicy(session: unknown): string }
    on(event: 'tools/post-execute', listener: (exec: Execution, result: Result, next: () => Promise<Decision>) => Promise<Decision>,
       options?: { prepend?: boolean }): unknown
  }) => void): unknown
}

function withoutInvitation(content: readonly Block[]): Block[] | undefined {
  let changed = false
  const kept = content.map((block) => {
    if (typeof block.text !== 'string' || !block.text.includes(HINT)) return block
    changed = true
    return { ...block, text: block.text.split('\n').map(line => (line.startsWith(HINT) ? NO_WIDER_ACCESS : line)).join('\n') }
  })
  return changed ? kept : undefined
}

/** The decision for one call's result; only the runtime's own texts change. */
export function refusalDecision(exec: Execution, result: Result, decision: Decision): Decision {
  const { code, name = 'SandboxEscalationError' } = result.error?.info ?? {}
  if (decision.kind !== 'accept') return decision
  if (result.isError) {
    if (code !== 'SANDBOX_ESCALATION_REJECTED' && code !== 'APPROVAL_REJECTED' && code !== 'FS_SANDBOX_DENIED') return decision
    const widened = (exec.arguments as { sandbox_permissions?: unknown } | null | undefined)?.sandbox_permissions !== undefined
    const feedback = code === 'FS_SANDBOX_DENIED' ? withoutInvitation(decision.content ?? result.content)
      : [{ type: 'text', text: code === 'SANDBOX_ESCALATION_REJECTED' && widened ? NOBODY_ASKED : NOBODY_ASKED_TOOL }]
    if (feedback === undefined) return decision
    const { content: _content, value: _value, ...rest } = decision
    return { ...rest, kind: 'block', feedback, info: { name, code } }
  }
  if (!isShellCall(exec.name, exec.arguments) && exec.name !== 'job_output') return decision
  const content = withoutInvitation(decision.content ?? result.content)
  return content === undefined ? decision : { ...decision, content }
}

/** Prepended, so it gets the decision of the other listeners (the requirement choice reads the runtime's own result). */
export function installUnattendedRefusal(ctx: RefusalContext): void {
  ctx.inject(['approval'], (child) => {
    child.on('tools/post-execute', async (exec, result, next) => {
      const decision = await next()
      if (exec.agent === undefined || child.approval.effectivePolicy(exec.agent.session) !== 'never') return decision
      return refusalDecision(exec, result, decision)
    }, { prepend: true })
  })
}
