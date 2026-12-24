/**
 * Start view logic without React: whether a usable model route exists, when
 * the Start view shows itself, the Test connection request and its localized
 * outcome, and the unsent drafts the optics entry points prepare.
 *
 * Nothing here submits a prompt or blocks a run: the Start view is shown and
 * acted on only by the user, and drafts are only placed in the composer.
 */
import {
  CONNECTION_TEST_ROUTE, parseResult,
  type ConnectionTestRequest, type ConnectionTestResult, type FailureClass,
} from '../connection-check.ts'
import type { WorkbenchDict } from './locales.ts'

/** What the runtime's model catalog says about model routes. */
export type RouteView =
  | { readonly state: 'loading' }
  /** No route can serve a model now (nothing configured, or a key is missing). */
  | { readonly state: 'none'; readonly provider: string | undefined; readonly model: string | undefined }
  /** The default route lists the default model: new Sessions can run. */
  | { readonly state: 'ready'; readonly provider: string; readonly model: string; readonly routable: readonly string[] }
  /**
   * Another route works, but the default model new Sessions use does not
   * (its key is missing, or its route does not list that model). A sent draft
   * would fail until the user picks a working model or fixes the default.
   */
  | { readonly state: 'unusable'; readonly provider: string | undefined; readonly model: string | undefined; readonly routable: readonly string[] }
  /** The catalog could not be read; the Start view does not open itself on this. */
  | { readonly state: 'error'; readonly message: string }

/** The subset of `models/catalog` the Start view reads. */
export interface CatalogFace {
  readonly default?: { readonly provider?: unknown; readonly model?: unknown }
  readonly routableProviders?: readonly unknown[]
  readonly groups?: readonly { readonly id?: unknown; readonly models?: readonly { readonly id?: unknown }[] }[]
}

/**
 * Route readiness from the model catalog, by the rule the composer's model
 * selector uses (upstream `ui-model-selection` directory): the default
 * selection is routable when its provider group lists its model. New
 * Sessions start on `catalog.default`, so another working route alone is not
 * "ready".
 * @param catalog - the `models/catalog` value.
 * @returns the route view.
 */
export function routeViewOf(catalog: CatalogFace): RouteView {
  const provider = typeof catalog.default?.provider === 'string' ? catalog.default.provider : undefined
  const model = typeof catalog.default?.model === 'string' ? catalog.default.model : undefined
  const routable = (catalog.routableProviders ?? []).filter((p): p is string => typeof p === 'string')
  if (routable.length === 0) return { state: 'none', provider, model }
  if (provider !== undefined && model !== undefined && routable.includes(provider)
    && (catalog.groups ?? []).some(g => g.id === provider && (g.models ?? []).some(m => m.id === model))) {
    return { state: 'ready', provider, model, routable }
  }
  return { state: 'unusable', provider, model, routable }
}

/** One provider route the model picker lists, with its models (the catalog's routable groups). */
export interface ModelGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly { readonly id: string; readonly name: string }[]
}

/**
 * The model picker's choices: every catalog group that lists models (the catalog only lists routes that can serve
 * one now), by display name.
 * @param catalog - the `models/catalog` value.
 * @returns the groups.
 */
export function modelGroupsOf(catalog: CatalogFace): ModelGroup[] {
  return (catalog.groups ?? []).flatMap((g) => {
    if (typeof g.id !== 'string' || g.id === '') return []
    const name = typeof (g as { name?: unknown }).name === 'string' && (g as { name: string }).name !== '' ? (g as { name: string }).name : g.id
    const models = (g.models ?? []).flatMap(m => typeof m.id === 'string' && m.id !== ''
      ? [{ id: m.id, name: typeof (m as { name?: unknown }).name === 'string' && (m as { name: string }).name !== '' ? (m as { name: string }).name : m.id }]
      : [])
    return models.length === 0 ? [] : [{ id: g.id, name, models }]
  })
}

/** `provider\u0000model`: one picker value. */
export const choiceKey = (provider: string, model: string): string => `${provider}\u0000${model}`
export function parseChoice(key: string): { provider: string; model: string } | undefined {
  const at = key.indexOf('\u0000')
  return at <= 0 || at === key.length - 1 ? undefined : { provider: key.slice(0, at), model: key.slice(at + 1) }
}

/**
 * The picker's initial choice: the current default when it can run, else the first model listed.
 * @param groups - picker groups.
 * @param route - route readiness.
 * @returns the choice key, or undefined without any model.
 */
export function initialChoice(groups: readonly ModelGroup[], route: RouteView): string | undefined {
  if ((route.state === 'ready' || route.state === 'unusable' || route.state === 'none') && route.provider !== undefined && route.model !== undefined
    && groups.some(g => g.id === route.provider && g.models.some(m => m.id === route.model))) {
    return choiceKey(route.provider, route.model)
  }
  const first = groups[0]
  return first === undefined ? undefined : choiceKey(first.id, first.models[0]!.id)
}

/** Route states in which new Sessions cannot run, so the Start view shows itself. */
export function routeNeedsSetup(route: RouteView): boolean {
  return route.state === 'none' || route.state === 'unusable'
}

/** Start view state: the route plus the user's own choice in this window. */
export interface StartState {
  readonly route: RouteView
  /** `undefined` while the user made no choice: then the Start view follows the route. */
  readonly open: boolean | undefined
  /**
   * Whether the default model for new chats was ever chosen (false: it is still the runtime's own default, which
   * nobody picked); undefined while unknown.
   */
  readonly defaultChosen?: boolean | undefined
}

export const INITIAL_START: StartState = { route: { state: 'loading' }, open: undefined }

/**
 * How the Start view's model card reads a route. A default nobody chose that cannot be used is not an error to
 * report: the user is asked to choose a model for new chats among the ones that work (`choose`).
 * @param route - route readiness.
 * @param defaultChosen - whether the default was ever chosen.
 * @returns the card's state.
 */
export function modelCardState(route: RouteView, defaultChosen: boolean | undefined): RouteView['state'] | 'choose' {
  if (route.state === 'unusable' && defaultChosen === false) return 'choose'
  return route.state
}

/**
 * The model a conversation uses for its next step, when a route can serve it now.
 * @param selection - the conversation's `modelSelection` projection.
 * @param groups - the routes that can serve a model now.
 * @returns the model, or undefined when it has none of its own or its route is gone.
 */
export function usableSelection(selection: unknown, groups: readonly ModelGroup[]): { provider: string; model: string } | undefined {
  const next = (selection as { next?: { provider?: unknown; model?: unknown } | null } | undefined)?.next
  const group = groups.find(g => g.id === next?.provider)
  const model = group?.models.find(m => m.id === next?.model)
  return group === undefined || model === undefined ? undefined : { provider: group.id, model: model.id }
}

/** What an undo's result says about the model for new chats (see {@link undoModelLine}). */
export type UndoModelLine =
  /** The launcher reported that the undo left a default it made unusable, and the live default is still that one. */
  | { readonly kind: 'undo-unusable'; readonly provider: string | undefined; readonly model: string | undefined }
  /** The live default was never chosen and cannot be used: a choice to make (the model card's M1 line). */
  | { readonly kind: 'choose' }
  /** No route can serve a model at all now. */
  | { readonly kind: 'none' }
  /** The live default (a chosen one) cannot be used; `byUndo` when its route is one the import brought. */
  | { readonly kind: 'unusable'; readonly provider: string | undefined; readonly model: string | undefined; readonly byUndo: boolean }
  /** The live default is the one the undo put back, and it works. */
  | { readonly kind: 'restored'; readonly provider: string; readonly model: string }
  /** The undo cleared the default, and the app's own default (still unchosen) works. */
  | { readonly kind: 'cleared' }

/** The launcher's record of an undo, as far as the model for new chats is concerned. */
export interface UndoModelRecord {
  /** The default the undo put back; null: it cleared it (none was chosen before the import). */
  readonly restored?: { readonly provider: string; readonly model: string } | null | undefined
  /** The default the undo left in place but made unusable (IMPORT_UNDO_DEFAULT_MODEL_UNUSABLE). */
  readonly unusable?: { readonly route?: string | undefined; readonly model?: string | undefined } | undefined
  /** Whether a route was brought by the import (added, or the older folder's default). */
  readonly brought: (provider: string) => boolean
}

/**
 * The undo result's model line. The live default (the catalog route plus whether it was ever chosen, as the model
 * card reads it) decides; the launcher's record only chooses the words, and only while the live default is still the
 * one the undo left. So the line never contradicts the model card beside it, and once the user picks a working model
 * a stale warning, or a stale "restored"/"cleared" line, goes away.
 * @param record - the launcher's record of the undo.
 * @param route - the live route readiness.
 * @param defaultChosen - whether the live default was ever chosen (undefined while unknown).
 * @returns the line, or undefined when nothing needs saying (or the live state is not known yet).
 */
export function undoModelLine(record: UndoModelRecord, route: RouteView, defaultChosen: boolean | undefined): UndoModelLine | undefined {
  if (route.state === 'loading') return undefined
  if (route.state === 'error') {
    // The live state cannot be read: say only what the launcher recorded as a problem.
    return record.unusable === undefined ? undefined : { kind: 'undo-unusable', provider: record.unusable.route, model: record.unusable.model }
  }
  const isLive = (provider: string | undefined, model: string | undefined): boolean =>
    provider !== undefined && provider === route.provider && (model === undefined || model === route.model)
  if (route.state === 'ready') {
    const restored = record.restored
    if (restored !== undefined && restored !== null && isLive(restored.provider, restored.model)) {
      return { kind: 'restored', provider: restored.provider, model: restored.model }
    }
    if (restored === null && defaultChosen === false) return { kind: 'cleared' }
    return undefined
  }
  // The live default cannot run.
  if (record.unusable !== undefined && isLive(record.unusable.route, record.unusable.model)) {
    return { kind: 'undo-unusable', provider: route.provider, model: route.model }
  }
  if (modelCardState(route, defaultChosen) === 'choose') return { kind: 'choose' }
  if (route.state === 'none') return { kind: 'none' }
  return { kind: 'unusable', provider: route.provider, model: route.model, byUndo: route.provider !== undefined && record.brought(route.provider) }
}

/** Shown when the user opened it, or, without a choice, while the default route cannot run. */
export function startVisible(s: StartState): boolean {
  return s.open ?? routeNeedsSetup(s.route)
}

/**
 * Apply a new route view. A Start view that showed itself for a missing route
 * stays open when the route becomes usable, so the user who just saved a key
 * can test it and pick an entry point; a later page load without that choice
 * no longer shows it.
 * @param s - current state.
 * @param route - the new route view.
 * @returns the next state.
 */
export function withRoute(s: StartState, route: RouteView): StartState {
  const keepOpen = s.open === undefined && startVisible(s) && !routeNeedsSetup(route)
  return { ...s, route, open: keepOpen ? true : s.open }
}

/** Dictionary keys of a failure class's short message and what to try. */
export function failureKeys(failure: FailureClass): { readonly title: keyof WorkbenchDict; readonly hint: keyof WorkbenchDict } {
  return { title: `test.fail.${failure}` as keyof WorkbenchDict, hint: `test.hint.${failure}` as keyof WorkbenchDict }
}

/** Client outcome of one Test connection press. */
export type TestOutcome =
  | { readonly state: 'running'; readonly provider: string | undefined }
  | { readonly state: 'done'; readonly result: ConnectionTestResult }
  /** The check itself could not run (the page lost its connection, or a plugin without the route). */
  | { readonly state: 'unavailable'; readonly status: number | undefined }

/**
 * Ask the Host to test a route (POST to the plugin's exact Fetch route, a
 * relative URL under the page's own origin and authentication). The request
 * carries no key: the Host uses the stored credential and returns no secret.
 * @param fetcher - `fetch`.
 * @param request - the route to test; empty tests the default route.
 * @param signal - cancellation.
 * @returns the outcome.
 */
export async function requestConnectionTest(
  fetcher: typeof fetch, request: ConnectionTestRequest, signal?: AbortSignal,
): Promise<TestOutcome> {
  let response: Response
  try {
    response = await fetcher(CONNECTION_TEST_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    })
  } catch {
    return { state: 'unavailable', status: undefined }
  }
  if (!response.ok) return { state: 'unavailable', status: response.status }
  let body: unknown
  try { body = await response.json() } catch { return { state: 'unavailable', status: response.status } }
  const result = parseResult(body)
  return result === undefined ? { state: 'unavailable', status: response.status } : { state: 'done', result }
}

/** The optics entry points that prepare a draft. */
export const DRAFT_KINDS = ['new', 'prescription', 'project', 'analyze'] as const
export type DraftKind = typeof DRAFT_KINDS[number]

/**
 * The unsent draft of an entry point in the current language.
 * @param kind - the entry point.
 * @param t - translate function over the workbench dictionary.
 * @param vars - `path`: the project folder the user picked (`project` only).
 * @returns the draft text.
 */
export function draftText(kind: DraftKind, t: (key: keyof WorkbenchDict) => string, vars: { readonly path?: string } = {}): string {
  const template = t(`draft.${kind}` as keyof WorkbenchDict)
  return template.replaceAll('{path}', vars.path ?? t('draft.pathPlaceholder'))
}

/**
 * Whether a chat box already holds a draft's text, also with what the user filled in after its headings.
 * @param held - the chat box's text.
 * @param draft - the text of `draftText`.
 */
export function holdsDraft(held: string, draft: string): boolean {
  let from = 0
  for (const line of draft.split('\n')) {
    const at = held.indexOf(line.trim(), from)
    if (at < 0) return false
    from = at + line.trim().length
  }
  return true
}

/**
 * Key of the Models page provider-card extension for every pi-ai route: the pi-ai adapter's row id
 * (`PI_AI_ADAPTER_NS` of the Models page; the unit tests compare them).
 */
export const PI_AI_CARD_KEY = 'llm-pi-ai'

/** Bridge capability a Viewer announces in `ready` when it can show a bundled example itself. */
export const EXAMPLES_CAPABILITY = 'examples'
