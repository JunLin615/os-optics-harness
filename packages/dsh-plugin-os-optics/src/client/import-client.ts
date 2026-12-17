/**
 * Browser half of the in-app import (contract C3) and of "Use for new chats" (C5-model): calls to the plugin's Host
 * routes (relative URLs under the page's own origin and authentication), and the import status the Start view and
 * the result panel show. No React here.
 */
import {
  DEFAULT_MODEL_PATH, IMPORT_CONTINUE_PATH, IMPORT_REQUEST_PATH, IMPORT_ROLLBACK_PATH, IMPORT_STATUS_PATH, route,
  type DefaultModelAnswer, type ImportLang, type ImportStatusView, type RequestAnswer,
} from '../import-contract.ts'
import { cell, type Observable } from './observable.ts'

export type Fetcher = typeof fetch

async function call(fetcher: Fetcher, path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<{ status: number; body: unknown } | undefined> {
  try {
    const response = await fetcher(route(path), {
      method: init.method,
      ...(init.body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }),
      credentials: 'same-origin',
      cache: 'no-store',
    })
    let body: unknown
    try { body = await response.json() } catch { body = undefined }
    return { status: response.status, body }
  } catch {
    return undefined
  }
}

/**
 * Ask the Host to make a model the default for new chats.
 * @param fetcher - `fetch`.
 * @param request - provider, model, and `confirm` when the user chose it without a test.
 * @returns the Host's answer; `unavailable` when it could not be asked.
 */
export async function requestDefaultModel(fetcher: Fetcher, request: { provider: string; model: string; confirm?: boolean }): Promise<DefaultModelAnswer> {
  const answer = await call(fetcher, DEFAULT_MODEL_PATH, { method: 'POST', body: request })
  const body = answer?.body as DefaultModelAnswer | undefined
  if (body !== undefined && typeof body === 'object' && body !== null && typeof body.ok === 'boolean') return body
  return { ok: false, error: 'unavailable' }
}

/**
 * Whether the default model for new chats was ever chosen (the Host's view of the profile settings).
 * @param fetcher - `fetch`.
 * @returns true or false, or undefined when the Host could not say.
 */
export async function readDefaultModelChosen(fetcher: Fetcher): Promise<boolean | undefined> {
  const answer = await call(fetcher, DEFAULT_MODEL_PATH, { method: 'GET' })
  const chosen = (answer?.body as { chosen?: unknown } | undefined)?.chosen
  return answer?.status === 200 && typeof chosen === 'boolean' ? chosen : undefined
}

/** The client's language as the launcher's message language. */
export function importLang(locale: string): ImportLang {
  return locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

export type StatusCell = { readonly state: 'loading' } | { readonly state: 'error' } | { readonly state: 'ready'; readonly view: ImportStatusView }

export interface ImportControls {
  readonly status: Observable<StatusCell>
  refresh(): Promise<void>
  preflight(source: string): Promise<RequestAnswer | undefined>
  request(source: string, carry: boolean, lang: ImportLang): Promise<RequestAnswer | undefined>
  withdraw(): Promise<boolean>
  continueSession(importId: string, sessionId?: string): Promise<boolean>
  rollback(importId: string, lang: ImportLang): Promise<boolean>
  /** The result panel of this import was shown (kept per browser). */
  seen(importId: string): boolean
  markSeen(importId: string): void
}

const SEEN_KEY = 'osOptics.import.seen'
/** How often the status is re-read while the Host is still working on an import's conversations. */
const PENDING_POLL_MS = 1500
/** And for how long at most. */
const PENDING_POLL_LIMIT = 80

export function createImportControls(fetcher: Fetcher, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage): ImportControls {
  const status = cell<StatusCell>({ state: 'loading' })
  let polls = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const refresh = async (): Promise<void> => {
    const answer = await call(fetcher, IMPORT_STATUS_PATH, { method: 'GET' })
    const view = answer?.status === 200 ? answer.body as ImportStatusView | undefined : undefined
    if (view === undefined || typeof view !== 'object' || typeof view.available !== 'boolean') {
      status.set({ state: 'error' })
      return
    }
    status.set({ state: 'ready', view })
    // Re-read while an older conversation is still being carried over, or, after an undo, until the Host has looked at
    // the models of the kept continued conversations.
    const pending = Object.values(view.latest?.continuation ?? {}).some(c => c.state === 'pending') || view.latest?.undoModels?.state === 'pending'
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (pending && view.canContinue && polls < PENDING_POLL_LIMIT) {
      polls += 1
      timer = setTimeout(() => { void refresh() }, PENDING_POLL_MS)
    } else if (!pending) {
      polls = 0
    }
  }
  const readSeen = (): string[] => {
    try {
      const raw = JSON.parse(storage?.getItem(SEEN_KEY) ?? '[]') as unknown
      return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }
  const post = async (path: string, body: unknown): Promise<{ status: number; body: unknown } | undefined> => call(fetcher, path, { method: 'POST', body })
  return {
    status,
    refresh,
    preflight: async (source) => {
      const answer = await post(IMPORT_REQUEST_PATH, { action: 'preflight', source })
      return answer?.status === 200 ? answer.body as RequestAnswer : undefined
    },
    request: async (source, carry, lang) => {
      const answer = await post(IMPORT_REQUEST_PATH, { action: 'import', source, carry_conversations: carry, lang })
      await refresh()
      return answer?.status === 200 ? answer.body as RequestAnswer : undefined
    },
    withdraw: async () => {
      const answer = await post(IMPORT_REQUEST_PATH, { action: 'cancel' })
      await refresh()
      return answer?.status === 200 && (answer.body as { cancelled?: unknown }).cancelled === true
    },
    continueSession: async (importId, sessionId) => {
      const answer = await post(IMPORT_CONTINUE_PATH, { import_id: importId, ...(sessionId === undefined ? {} : { session_id: sessionId }) })
      await refresh()
      return answer?.status === 200
    },
    rollback: async (importId, lang) => {
      const answer = await post(IMPORT_ROLLBACK_PATH, { import_id: importId, lang })
      await refresh()
      return answer?.status === 200
    },
    seen: importId => readSeen().includes(importId),
    markSeen: (importId) => {
      const seen = readSeen()
      if (seen.includes(importId)) return
      try { storage?.setItem(SEEN_KEY, JSON.stringify([...seen.slice(-20), importId])) } catch { /* storage unavailable */ }
    },
  }
}
