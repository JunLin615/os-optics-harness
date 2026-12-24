/** One finished shell call as the plugin gets to see it: live (the tool's value) and after a restart (its stored text). */
import { shellCall, storedShellCalls, type ShellCall } from '../../src/team-observer.ts'

/** `tool`: the shell tool, `bash` unless it says otherwise. */
export interface Finished { command: string; exit: number; stdout: string; stderr?: string; tool?: string }

/** Largest stream the runtime's shell keeps (its end), and the text the spill policy leaves inline (both ends). */
const SHELL_BYTES = 64_000
const INLINE = 40_000

/** What the runtime's bash tool renders for the model (`dsh-tool-bash` `renderResult`), cut like its spill policy does. */
export function renderedText({ exit, stdout, stderr = '' }: Finished): string {
  const kept = stdout.length > SHELL_BYTES ? `${stdout.slice(-SHELL_BYTES)}\n[output truncated; full output: /spill/stdout.txt]` : stdout
  let text = kept
  if (stderr !== '') text += `${text === '' || text.endsWith('\n') ? '' : '\n'}[stderr]\n${stderr}`
  if (text === '') text = '(no output)'
  if (exit !== 0) text += `${text.endsWith('\n') ? '' : '\n'}[exit code: ${exit}]`
  if (text.length <= INLINE) return text
  return `${text.slice(0, INLINE / 2)}\n\n[...]\n\n${text.slice(-INLINE / 2)}\n\n(Omitted ${text.length - INLINE} bytes. Full formatted result stored at: /spill/bash.txt. Read it.)`
}

/** The same call live and rebuilt from the Session's events. */
export function bothWays(done: Finished): [live: ShellCall, stored: ShellCall] {
  const text = renderedText(done)
  const { tool = 'bash' } = done
  const live = shellCall({ command: done.command }, {
    isError: false, value: { exitCode: done.exit, stdout: { text: done.stdout.slice(-SHELL_BYTES) }, stderr: { text: done.stderr ?? '' } }, content: [{ type: 'text', text }],
  }, tool)!
  const [stored] = storedShellCalls([
    { type: 'tool/call', data: { name: tool, callId: 'c', arguments: { command: done.command } } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c', isError: false, content: [{ type: 'text', text }] } } },
  ])
  return [live, stored!]
}
