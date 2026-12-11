/** A tiny observable value with the `getSnapshot`/`subscribe` face the DSH renderer binds as hooks. */
export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** Writable observable cell. */
export interface Cell<T> extends Observable<T> {
  set(next: T): void
  update(fn: (current: T) => T): void
}

/**
 * Create a cell. Listeners run synchronously after an identity change; one
 * throwing listener does not starve the others.
 * @param initial - first value.
 * @returns the cell.
 */
export function cell<T>(initial: T): Cell<T> {
  let value = initial
  const listeners = new Set<() => void>()
  const set = (next: T): void => {
    if (Object.is(next, value)) return
    value = next
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[os-optics] listener failed', error)
      }
    }
  }
  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set,
    update: fn => { set(fn(value)) },
  }
}
