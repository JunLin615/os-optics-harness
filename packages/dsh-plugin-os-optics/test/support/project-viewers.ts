/**
 * Start the OS Optics launcher's project Viewers (os-optics-agent `ProjectViewers`, through
 * `test/support/project-viewers.py`) for a test runtime's data folder, with the real Kit. Needs two variables:
 *
 *   OSO_AGENT_REPO       an os-optics-agent checkout (its packaging/launcher/oso_launcher.py)
 *   OS_OPTICS_KIT_VENV   a virtual environment with the Kit and the engine (os-optics-kit view --live --embed --tree); on
 *                        Windows a whole Python installation, whose `python.exe` is at its top as in the bundle
 *
 * `projectViewersUnavailable()` says why a test cannot run, or undefined.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const WINDOWS = process.platform === 'win32'
const kitPython = (): string => join(process.env.OS_OPTICS_KIT_VENV!, ...(WINDOWS ? ['python.exe'] : ['bin', 'python']))
/** The scratch folder's own temporary folder and caches. */
const scratchEnv = (root: string): NodeJS.ProcessEnv => ({ TMPDIR: join(root, 'tmp'), TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'), XDG_CACHE_HOME: join(root, 'xdg-cache'), MPLCONFIGDIR: join(root, 'mpl') })

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'project-viewers.py')

export function projectViewersUnavailable(): string | undefined {
  const agent = process.env.OSO_AGENT_REPO
  const venv = process.env.OS_OPTICS_KIT_VENV
  if (agent === undefined || !existsSync(join(agent, 'packaging', 'launcher', 'oso_launcher.py'))) return 'OSO_AGENT_REPO names no os-optics-agent checkout'
  if (venv === undefined || !existsSync(WINDOWS ? join(venv, 'python.exe') : join(venv, 'pyvenv.cfg'))) return 'OS_OPTICS_KIT_VENV names no Python with the Kit'
  return undefined
}

export interface ProjectViewersService {
  readonly pid: number
  /** Ends the loop (its stdin), which stops every Viewer it started; resolves once the process has exited. */
  stop(): Promise<void>
  log(): string
}

/**
 * @param data - the runtime's data folder (`OS_OPTICS_DATA_DIR` of its Host).
 * @param origin - the workbench origin the Viewers must admit.
 * @param root - a fresh folder for the test bundle (and the Viewers' TMPDIR and caches).
 * @param startup - the runtime's startup workspace: the launcher serves it with its own Viewer, never a project one.
 */
export async function startProjectViewers(data: string, origin: string, root: string, startup?: string): Promise<ProjectViewersService> {
  mkdirSync(join(root, 'tmp'), { recursive: true })
  const venv = process.env.OS_OPTICS_KIT_VENV!
  const env = { ...process.env, ...scratchEnv(root) }
  const proc: ChildProcess = spawn(kitPython(), ['-I', SCRIPT, process.env.OSO_AGENT_REPO!, venv, data, origin, join(root, 'bundle'), ...(startup === undefined ? [] : [startup])],
    { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let output = ''
  proc.stderr!.on('data', (d) => { output += String(d) })
  const lines = createInterface({ input: proc.stdout! })
  const ready = await new Promise<{ pid: number }>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`project Viewers did not start: ${output.slice(-2000)}`)) }, 60_000)
    lines.once('line', (line) => { clearTimeout(timer); resolve(JSON.parse(line) as { pid: number }) })
    proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`project Viewers exited ${code}: ${output.slice(-2000)}`)) })
  })
  const exited = new Promise<void>(resolve => { if (proc.exitCode !== null) resolve(); else proc.once('exit', () => { resolve() }) })
  return {
    pid: ready.pid,
    log: () => output,
    stop: async () => {
      proc.stdin!.end()
      const timer = setTimeout(() => { proc.kill('SIGKILL') }, 30_000)
      await exited
      clearTimeout(timer)
    },
  }
}

/**
 * What a conversation's agent does in a project: `os-optics-kit live run PROJECT --out-dir OUT --session SESSION` with
 * the real Kit, in the project folder (its default live channel). Resolves with the command's stdout.
 * @param cwd - the project folder.
 * @param project - the Project file, relative to `cwd`.
 * @param out - the run folder, relative to `cwd`.
 * @param session - the conversation that publishes the run.
 * @param root - a scratch folder for TMPDIR and caches.
 */
export async function kitLiveRun(cwd: string, project: string, out: string, session: string, root: string): Promise<string> {
  mkdirSync(join(root, 'tmp'), { recursive: true })
  const env: NodeJS.ProcessEnv = { ...process.env, ...scratchEnv(root) }
  delete env.OS_OPTICS_KIT_LIVE_CHANNEL
  return await new Promise((resolve, reject) => {
    execFile(kitPython(), ['-m', 'os_optics_kit', 'live', 'run', project, '--out-dir', out, '--session', session],
      { cwd, env, timeout: 180_000, maxBuffer: 16 << 20 }, (error, stdout, stderr) => {
        if (error !== null) reject(new Error(`live run failed: ${String(error)}\n${stderr.slice(-2000)}`))
        else resolve(stdout)
      })
  })
}

/** Whether a process runs. */
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}
