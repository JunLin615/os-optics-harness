/** One Python process of the Kit, driven by JSON lines (`bridge.py`). */
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { Receipt } from '../team-control/contract.ts'

/** The build puts the script here, so the plugin is one file. */
declare const __OS_OPTICS_RUN_BRIDGE__: string | undefined
const source = (): string => typeof __OS_OPTICS_RUN_BRIDGE__ === 'string' ? __OS_OPTICS_RUN_BRIDGE__
  : readFileSync(new URL('./bridge.py', import.meta.url), 'utf8')

export class BridgeError extends Error {
  readonly code: string
  /** Of a job: whether the Kit had admitted it, so that it may have spent CPU time. */
  readonly admitted: boolean
  constructor(code: string, message: string, admitted = true) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    this.admitted = admitted
  }
}

type Waiting = { resolve(value: any): void; reject(error: Error): void }
/** What a job may leave behind while its process ends: the Kit's grace period and its reconciliation. */
const CLOSE_MS = 8000

export class Bridge {
  private readonly child: ChildProcess
  private readonly waiting = new Map<number, Waiting>()
  private readonly ended: Promise<void>
  private last = 0
  private failure: BridgeError | undefined
  onReceipt: (receipt: Receipt) => void = () => {}

  private constructor(side: 'meter' | 'ledger', python: string, options: { cwd?: string; env: NodeJS.ProcessEnv }) {
    // Isolated: neither the current folder nor PYTHONPATH may put a module before the Kit's.
    this.child = spawn(python, ['-I', '-u', '-c', source(), side], { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
    let stderr = ''
    this.child.stderr!.setEncoding('utf8').on('data', (text: string) => { stderr = (stderr + text).slice(-2000) })
    this.child.stdin!.on('error', () => {})
    const fail = (why: string): void => {
      this.failure ??= new BridgeError('KIT_UNAVAILABLE', `the Kit's ${side} process ${why}${stderr.trim() === '' ? '' : `: ${stderr.trim().split('\n').at(-1)}`}`)
      for (const { reject } of this.waiting.values()) reject(this.failure)
      this.waiting.clear()
    }
    this.ended = new Promise((resolve) => {
      this.child.on('error', (error) => { fail(`did not start (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`); resolve() })
      this.child.on('close', (code) => { fail(`ended with ${code}`); resolve() })
    })
    createInterface({ input: this.child.stdout! }).on('line', (line) => {
      let message: { id?: number; receipt?: Receipt; value?: unknown; error?: { code: string; message: string; admitted?: boolean } }
      try { message = JSON.parse(line) as typeof message } catch {
        fail('sent a line that is no JSON')
        this.child.kill()
        return
      }
      const { id = 0, receipt, value, error } = message
      if (receipt !== undefined) return this.onReceipt(receipt)
      const item = this.waiting.get(id)
      this.waiting.delete(id)
      if (error === undefined) item?.resolve(value)
      else item?.reject(new BridgeError(error.code, error.message, error.admitted))
    })
  }

  /** Start one side and wait until the Kit is loaded. */
  static async start(side: 'meter' | 'ledger', python: string, options: { cwd?: string; environment?: Readonly<Record<string, string>> } = {}): Promise<Bridge> {
    // As for the agents' own shells: no credentials and no DSH_* value of this process.
    const { scrubbedParentEnv } = await import('@deepseek-ai/dsh-subprocess')
    const bridge = new Bridge(side, python, { ...(options.cwd === undefined ? {} : { cwd: options.cwd }), env: { ...scrubbedParentEnv(), ...options.environment } })
    await new Promise((resolve, reject) => { bridge.waiting.set(0, { resolve, reject }) })
    return bridge
  }

  /** The number of the request and its answer. */
  request<T>(op: string, args: object = {}): { id: number; answer: Promise<T> } {
    const id = ++this.last
    const answer = new Promise<T>((resolve, reject) => {
      if (this.failure !== undefined) return reject(this.failure)
      this.waiting.set(id, { resolve, reject })
      this.child.stdin!.write(JSON.stringify({ id, op, args }) + '\n')
    })
    return { id, answer }
  }

  call<T>(op: string, args: object = {}): Promise<T> { return this.request<T>(op, args).answer }

  /** End the process. The meter cancels and settles what still runs. */
  async close(): Promise<void> {
    this.child.stdin!.end()
    const timer = setTimeout(() => { this.child.kill('SIGKILL') }, CLOSE_MS)
    await this.ended
    clearTimeout(timer)
  }
}
