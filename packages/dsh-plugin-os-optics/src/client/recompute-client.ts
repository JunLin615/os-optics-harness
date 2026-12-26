/**
 * Browser half of the Live page's "Recompute in the app" (os-optics-kit#250; `../recompute-contract.ts`).
 *
 * The pool hands over a request only from the visible Live page that proved itself and announced `recompute`
 * (viewer-pool.ts), its shape already checked (viewer-protocol.ts). This module runs nothing itself: it asks the plugin
 * Host whether the run could start now (`check`: a `live run` the allow-list accepts, paths inside the workspace the
 * Viewer serves, a writable workspace, a Kit, no other run), shows the user what would run and waits for a yes, and
 * only then asks the Host to start it, which runs the bundled Kit with the argument list (never through a shell). It
 * then follows the run to its end. Every answer goes back to the page as `os-optics.recompute.status` naming the
 * request's own id: `started`; `refused` with `WORKSPACE_READ_ONLY`, `BUSY`, `DECLINED` (the user said no),
 * `KIT_UNAVAILABLE` or another code; `failed` or `finished`.
 */
import { RECOMPUTE_PATH, SESSION_ID, parseRunArguments, type RecomputeAnswer, type RecomputeBody, type RecomputeRequest } from '../recompute-contract.ts'
import { route } from '../import-contract.ts'
import type { RecomputeContext } from './viewer-pool.ts'
import { recomputeStatus, type ViewerLocale, type ViewerRecomputeStatus } from './viewer-protocol.ts'

/** What the user is shown before anything runs. */
export interface RecomputeConfirmation {
  /** `"<case>/<n>"`. */
  readonly attempt: string
  /** The command as the Viewer gives it (the log line only). */
  readonly command: string
  /** What runs: `os-optics-kit` and these arguments, word by word. */
  readonly argv: readonly string[]
  readonly runDir: string
  readonly workspace: string
  /** The Engine arguments from the attempt's record (after `--`), shown apart. */
  readonly engineArgs: readonly string[]
}

export interface RecomputeClientDeps {
  readonly fetcher: typeof fetch
  /** Ask the user; true to run. */
  readonly confirm: (view: RecomputeConfirmation) => Promise<boolean>
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  /** How often a started run is asked about (ms). */
  readonly pollMs?: number
}

/** A started run is asked about this often. */
export const RECOMPUTE_POLL_MS = 2000
/** Unanswered status questions in a row after which the run counts as lost to the workbench. */
export const LOST_AFTER = 45

const FINAL: ReadonlySet<string> = new Set(['failed', 'finished'])

/**
 * The pool's `recompute` handler: one recomputation at a time per window.
 * @param deps - the Host route, the confirmation, timers.
 * @returns the handler.
 */
export function recomputeHandler(deps: RecomputeClientDeps):
(request: RecomputeRequest, context: RecomputeContext, reply: (status: ViewerRecomputeStatus) => boolean) => void {
  let active: string | undefined
  const wait = (ms: number): Promise<void> => new Promise((done) => { (deps.setTimer ?? setTimeout)(() => { done() }, ms) })
  const call = async (body: RecomputeBody): Promise<RecomputeAnswer | undefined> => {
    try {
      const response = await deps.fetcher(route(RECOMPUTE_PATH), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store',
      })
      if (!response.ok) return undefined
      const answer = await response.json() as RecomputeAnswer
      return answer !== null && typeof answer === 'object' && typeof answer.state === 'string' ? answer : undefined
    } catch {
      return undefined
    }
  }
  return (request, context, reply) => {
    const id = request.requestId
    const refuse = (reason: string, message?: string): void => { reply(recomputeStatus(id, 'refused', reason, message)) }
    if (active !== undefined) {
      refuse('BUSY', 'The app is already handling a recomputation.')
      return
    }
    const parsed = parseRunArguments(request.argv)
    if (!parsed.ok) {
      refuse(parsed.refusal.code, parsed.refusal.message)
      return
    }
    const focus = context.focus
    const workspace = context.workspacePath
    if (focus === undefined || workspace === undefined || workspace === '') {
      refuse('INVALID_REQUEST', 'The app does not know which workspace this Viewer serves.')
      return
    }
    active = id
    const conversation = focus.conversationId ?? focus.sessionId
    const body = {
      request_id: id, workspace_path: workspace,
      ...(SESSION_ID.test(conversation) ? { session_id: conversation } : {}),
      ...(SESSION_ID.test(focus.sessionId) ? { focused_id: focus.sessionId } : {}),
      browsing: focus.scope === 'workspace', argv: request.argv, run_dir: request.runDir,
    }
    void (async () => {
      try {
        const checked = await call({ op: 'check', ...body })
        if (checked === undefined) { refuse('UNAVAILABLE', 'The app did not answer. Run the command instead.'); return }
        if (checked.state !== 'ok') { refuse(checked.reason ?? 'REFUSED', checked.message); return }
        let yes = false
        try {
          yes = await deps.confirm({
            attempt: request.attempt, command: request.command, argv: request.argv, runDir: request.runDir, workspace,
            engineArgs: Array.isArray(checked.engine_args) ? checked.engine_args.filter((a): a is string => typeof a === 'string') : parsed.run.engineArgs,
          })
        } catch { yes = false }
        if (!yes) { refuse('DECLINED', 'You cancelled the recomputation.'); return }
        const started = await call({ op: 'start', ...body })
        if (started === undefined) { refuse('UNAVAILABLE', 'The app did not answer. Run the command instead.'); return }
        if (started.state !== 'started') { refuse(started.reason ?? 'REFUSED', started.message); return }
        reply(recomputeStatus(id, 'started'))
        let missed = 0
        for (;;) {
          await wait(deps.pollMs ?? RECOMPUTE_POLL_MS)
          const now = await call({ op: 'status', request_id: id })
          if (now === undefined) {
            if (++missed >= LOST_AFTER) { reply(recomputeStatus(id, 'failed', undefined, 'The app lost track of the recomputation.')); return }
            continue
          }
          missed = 0
          if (FINAL.has(now.state)) { reply(recomputeStatus(id, now.state as 'failed' | 'finished', undefined, now.message)); return }
        }
      } finally {
        active = undefined
      }
    })()
  }
}

/** The confirmation's words. */
const WORDS: Record<ViewerLocale, Record<'title' | 'body' | 'runDir' | 'engine' | 'go' | 'cancel', string>> = {
  en: {
    title: 'Recompute this result?',
    body: 'The app runs this command with its own Kit in the workspace {workspace}. It records a new attempt of {attempt}; the earlier record stays as it is.',
    runDir: 'New run directory: {runDir}',
    engine: 'Engine arguments from the run record:',
    go: 'Recompute',
    cancel: 'Cancel',
  },
  'zh-CN': {
    title: '重新计算此结果？',
    body: '应用将使用自带的 Kit 在工作区 {workspace} 中运行此命令。它会记录 {attempt} 的一次新尝试；原有记录保持不变。',
    runDir: '新的运行目录：{runDir}',
    engine: '来自运行记录的 Engine 参数：',
    go: '重新计算',
    cancel: '取消',
  },
}

const fill = (text: string, values: Record<string, string>): string => text.replace(/\{(\w+)\}/g, (all, key: string) => values[key] ?? all)

let open = false

/**
 * Show the confirmation as a modal dialog in this page (plain DOM: every value goes in as text, never as markup).
 * Focus starts on Cancel; Escape and the backdrop cancel; one dialog at a time (a second ask while one is open is a no).
 * @param view - what would run.
 * @param locale - the workbench language.
 * @param doc - the page's document.
 * @returns whether the user chose to run it.
 */
export function confirmRecompute(view: RecomputeConfirmation, locale: ViewerLocale, doc: Document = document): Promise<boolean> {
  if (open) return Promise.resolve(false)
  open = true
  const w = WORDS[locale]
  const opener = doc.activeElement as HTMLElement | null
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag)
    if (className !== undefined) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }
  const backdrop = el('div', 'oss-dialog-backdrop')
  backdrop.dataset.osOpticsRecompute = ''
  const dialog = el('div', 'oss-dialog')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  const title = el('h3', undefined, w.title)
  title.id = `oss-recompute-${Math.random().toString(36).slice(2)}`
  dialog.setAttribute('aria-labelledby', title.id)
  const code = el('pre', undefined, ['os-optics-kit', ...view.argv].map(word => (/^[A-Za-z0-9_./:=@%+,-]+$/.test(word) ? word : JSON.stringify(word))).join(' '))
  code.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto;margin:8px 0 0;padding:6px 8px;'
    + 'border-radius:6px;font:11px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:rgba(127,127,127,.12)'
  dialog.append(title, el('p', undefined, fill(w.body, { workspace: view.workspace, attempt: view.attempt })), code,
    el('p', undefined, fill(w.runDir, { runDir: view.runDir })))
  if (view.engineArgs.length > 0) {
    const engine = el('p', undefined, w.engine)
    const list = el('code', undefined, view.engineArgs.join(' '))
    list.style.cssText = 'display:block;overflow-wrap:anywhere;font:11px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace'
    dialog.append(engine, list)
  }
  const row = el('div', 'oss-row oss-row-end')
  row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px'
  const cancel = el('button', 'osw-reset', w.cancel)
  cancel.type = 'button'
  cancel.dataset.osOpticsRecomputeCancel = ''
  const go = el('button', 'osw-primary', w.go)
  go.type = 'button'
  go.dataset.osOpticsRecomputeGo = ''
  row.append(cancel, go)
  dialog.append(row)
  backdrop.append(dialog)
  ;(doc.querySelector('[data-os-optics-workbench]') ?? doc.body).append(backdrop)
  cancel.focus()
  return new Promise<boolean>((resolveChoice) => {
    const end = (yes: boolean): void => {
      backdrop.remove()
      open = false
      opener?.focus?.()
      resolveChoice(yes)
    }
    cancel.addEventListener('click', () => { end(false) })
    go.addEventListener('click', () => { end(true) })
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop) end(false) })
    backdrop.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); end(false) }
    })
  })
}
