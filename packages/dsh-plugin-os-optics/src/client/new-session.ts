/**
 * An explicit New session (the sidebar's New session of any workspace, its keyboard shortcut, or a workspace picked
 * to start one) takes the user to that conversation in the view they chose: when the Start view covers the
 * workbench, it closes. Intentional onboarding stays: the Start view a first run shows because no model is set up yet
 * (no choice made, setup needed) is kept, and the user can open Start again at any time.
 *
 * The runtime's sidebar, shortcut and workspace picker all call the `uiWorkspace` navigation's `startSession`, a method
 * of that service object, looked up at each call. The watcher wraps that one method on the service object (its own
 * property, removed again when the plugin goes away) and tells the workbench before it runs the original.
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

interface Navigation { startSession?: (...args: unknown[]) => unknown }

/**
 * Tell `onNewSession` before each `startSession` of the navigation service.
 * @param navigation - the `uiWorkspace` service.
 * @param onNewSession - called first (a failure there never stops the navigation).
 * @returns the undo: the service's own method again.
 */
export function watchNewSession(navigation: object, onNewSession: () => void): () => void {
  const target = navigation as Navigation
  const original = target.startSession
  if (typeof original !== 'function') return () => undefined
  const had = Object.prototype.hasOwnProperty.call(target, 'startSession')
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    try { onNewSession() } catch (error) { console.error('[os-optics] new session watcher failed', error) }
    return original.apply(this, args)
  }
  target.startSession = wrapped
  return () => {
    if (target.startSession !== wrapped) return
    if (had) target.startSession = original
    else delete target.startSession
  }
}
