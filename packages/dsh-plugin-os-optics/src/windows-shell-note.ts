/**
 * What an agent on Windows must know about its shell. The `pwsh` tool runs Windows PowerShell 5.1 when PowerShell 7 is
 * not installed (a stock Windows 10 or 11), and there several everyday habits break the Kit's and the Engine's files
 * and output (os-optics-harness#40). One system-prompt section, on Windows only.
 */
import type { AssembleContextLike, PresetsLike, ProgressHostContext } from './progress-updates.ts'

export const SECTION = 'os-optics:windows-shell'
/** After the persona, the progress updates (100) and a trial's section (101). */
export const ORDER = 102
export const TEXT = [
  'Your shell may be Windows PowerShell 5.1, not PowerShell 7. For its commands:',
  '- Write files that a tool will read with the tool\'s own `--out` or `--out-dir`, or with your file tools. In 5.1 `>` and `Out-File` write UTF-16, and `-Encoding utf8` adds a byte order mark.',
  '- Read text with `Get-Content -Encoding UTF8`. Without it 5.1 garbles anything but English.',
  '- Leave out `2>&1`: you get stderr anyway, and 5.1 rewrites it as error records that are no longer JSON.',
  '- To shorten output, let the command finish first: `$o = os-optics ...; $o | Select-Object -First 20`. Piping it straight into `Select-Object -First` stops it early and reports exit code 1.',
  '- `ConvertFrom-Json -Depth`, `-Encoding utf8NoBOM`, `&&` and `||` do not exist in 5.1.',
  '- In a Python script, start the tools as `[sys.executable, "-m", "os_optics_kit", ...]` or `"os_optics"`, not by their command names.',
].join('\n')

/** The section for one prompt: empty for an agent without a design shell (`chat`), and whenever that cannot be told. */
export function shellNote(context: AssembleContextLike | undefined, presets: PresetsLike | undefined): string {
  try {
    const agent = context?.agent
    const preset = agent === undefined ? undefined : presets?.composedPreset(agent.ctx)
    return preset === undefined || preset === 'chat' ? '' : TEXT
  } catch {
    return ''
  }
}

export function installWindowsShellNote(ctx: ProgressHostContext, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'win32') return
  ctx.inject(['systemPrompt', 'agentPresets'], (child) => {
    child.systemPrompt.section({ name: SECTION, order: ORDER, text: context => shellNote(context, child.agentPresets) })
  })
}
