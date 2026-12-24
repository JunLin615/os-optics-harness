/**
 * Leaving the Start view for a conversation the user asked for: an explicit New session, or an existing conversation
 * they pick (a sidebar row, the sidebar search, the automation page).
 *
 * An explicit New session (the sidebar's New session of any workspace, its keyboard shortcut, or a workspace picked
 * to start one) takes the user to that conversation in the view they chose: when the Start view covers the
 * workbench, it closes. Intentional onboarding stays: the Start view a first run shows because no model is set up yet
 * (no choice made, setup needed) is kept, and the user can open Start again at any time.
 *
 * A picked conversation is always shown, also on a first run: the Start view closes, so the click is seen to work.
 *
 * The runtime's sidebar, shortcut and workspace picker all call the `uiWorkspace` navigation's `startSession`, and
 * every pick of a conversation calls its `openSession` (its own restoration of the last one at startup does not).
 * They are methods of that service object, looked up at each call. The watcher wraps the one method on the service
 * object (its own property, removed again when the plugin goes away) and tells the workbench before it runs the original.
 * Framework-free so it runs under `node --test`.
 */
import { routeNeedsSetup, startVisible, type StartState } from './onboarding.ts'

/**
 * The Start view after an explicit New session.
 * @param s - the Start view state.
 * @returns the next state (the same object when nothing changes).
 */
export function startAfterNewSession(s: StartState): StartState {
  if (!startVisible(s)) return s
  // First-run onboarding: shown because setup is needed and the user made no choice yet.
  if (s.open === undefined && routeNeedsSetup(s.route)) return s
  return { ...s, open: false }
}

type Method = 'startSession' | 'openSession'
type Navigation = { [K in Method]?: (...args: unknown[]) => unknown }

function watch(navigation: object, method: Method, before: () => void): () => void {
  const target = navigation as Navigation
  const original = target[method]
  if (typeof original !== 'function') return () => undefined
  const had = Object.prototype.hasOwnProperty.call(target, method)
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    try { before() } catch (error) { console.error(`[os-optics] ${method} watcher failed`, error) }
    return original.apply(this, args)
  }
  target[method] = wrapped
  return () => {
    if (target[method] !== wrapped) return
    if (had) target[method] = original
    else delete target[method]
  }
}

/**
 * Tell `onNewSession` before each `startSession` of the navigation service.
 * @param navigation - the `uiWorkspace` service.
 * @param onNewSession - called first (a failure there never stops the navigation).
 * @returns the undo: the service's own method again.
 */
export const watchNewSession = (navigation: object, onNewSession: () => void): (() => void) =>
  watch(navigation, 'startSession', onNewSession)

/**
 * Tell `onPicked` before each `openSession` of the navigation service: the user picked a conversation.
 * @param navigation - the `uiWorkspace` service.
 * @param onPicked - called first (a failure there never stops the navigation).
 * @returns the undo: the service's own method again.
 */
export const watchPickedSession = (navigation: object, onPicked: () => void): (() => void) =>
  watch(navigation, 'openSession', onPicked)
