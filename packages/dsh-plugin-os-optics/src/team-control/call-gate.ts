/** Admission of model calls: a limit for the whole team and one call at a time per seat. First come, first served. */
import type { RunControlError } from './contract.ts'

export interface Admission {
  /** What the call had to wait for first; absent when it did not wait. */
  readonly waitedFor?: 'shared-limit' | 'post-busy'
  release(): void
}

interface Waiter {
  readonly seat: string
  readonly waitedFor: 'shared-limit' | 'post-busy'
  admit(admission: Admission): void
  refuse(error: Error): void
}

export class CallGate {
  private readonly busy = new Set<string>()
  private readonly queue: Waiter[] = []
  private closed: RunControlError | undefined

  readonly limit: number

  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('the call limit must be a positive integer')
    this.limit = limit
  }

  get active(): number { return this.busy.size }

  /** Wait for a slot. Rejects when `signal` aborts first or the gate closes. */
  acquire(seat: string, signal?: AbortSignal): Promise<Admission> {
    if (this.closed) return Promise.reject(this.closed)
    if (signal?.aborted) return Promise.reject(signal.reason)
    const blocked = this.busy.has(seat) || this.queue.some(w => w.seat === seat) ? 'post-busy'
      : this.busy.size >= this.limit ? 'shared-limit' : undefined
    if (blocked === undefined) return Promise.resolve(this.take(seat))
    return new Promise((resolve, reject) => {
      const drop = (): void => {
        const at = this.queue.indexOf(waiter)
        if (at >= 0) this.queue.splice(at, 1)
        reject(signal?.reason)
      }
      const waiter: Waiter = {
        seat, waitedFor: blocked,
        admit: (admission) => { signal?.removeEventListener('abort', drop); resolve(admission) },
        refuse: (error) => { signal?.removeEventListener('abort', drop); reject(error) },
      }
      this.queue.push(waiter)
      signal?.addEventListener('abort', drop, { once: true })
    })
  }

  /** Refuse every waiting and later call. Calls in flight keep their slot until they release it. */
  close(error: RunControlError): void {
    this.closed ??= error
    for (const waiter of this.queue.splice(0)) waiter.refuse(this.closed)
  }

  private take(seat: string, waitedFor?: Waiter['waitedFor']): Admission {
    this.busy.add(seat)
    let held = true
    return {
      ...(waitedFor === undefined ? {} : { waitedFor }),
      release: () => {
        if (!held) return
        held = false
        this.busy.delete(seat)
        this.drain()
      },
    }
  }

  private drain(): void {
    for (let at = 0; at < this.queue.length && this.busy.size < this.limit;) {
      const waiter = this.queue[at]!
      if (this.busy.has(waiter.seat)) { at++; continue }
      this.queue.splice(at, 1)
      waiter.admit(this.take(waiter.seat, waiter.waitedFor))
    }
  }
}
