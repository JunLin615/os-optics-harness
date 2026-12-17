/**
 * Delivery reassessment (promise 5 of `team-observer.ts`): what the observer does when the root lead is about to end
 * its turn after consequential design work that no independent review of this conversation covers, and no outcome was
 * written after that work (the outcome path, `os-optics-review-check`, owns a written outcome).
 *
 * The gap it closes: a design helper (a commander on a Kit task, a forked helper) satisfies the organisation
 * checkpoint, so the host-started review of an ignored checkpoint never comes, and the delivery review check needs an
 * `outcome.py write`. A lead that then optimises, decides and answers directly delivered with zero optical and mission
 * reviews and no word about it. A design helper's work is never a review.
 *
 * This module holds the pure parts: the decision and the notice texts. The observer gathers the facts and acts.
 */
import { LEAD_PRESET, type DesignMode } from './policy.ts'

export const DELIVERY_KIND = 'os-optics-delivery-review'
/** Delivery checks per conversation, whatever the scopes (the review check has the same bound). */
export const MAX_DELIVERY_CHECKS = 2
export const REVIEW_KINDS = Object.freeze(['optical', 'mission'] as const)
export type ReviewKind = typeof REVIEW_KINDS[number]
/** The name of the fresh staff helper the host starts for each review kind. */
export const REVIEWER_NAME: Readonly<Record<ReviewKind, string>> = Object.freeze({
  optical: 'optical-reviewer', mission: 'mission-reviewer',
})
export const REVIEWER_LABEL: Readonly<Record<ReviewKind, string>> = Object.freeze({
  optical: 'Independent optical review (started by OS Optics)',
  mission: 'Independent mission review (started by OS Optics)',
})

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** The lead is finishing after design work no independent review covers: reviews started, or the scope named. */
    'os-optics-delivery-review': { kind: 'os-optics-delivery-review'; form: 'notice'; summary: string }
  }
}

/** Everything the decision depends on, read before it. */
export interface DeliveryFacts {
  readonly mode: DesignMode
  readonly preset: string | undefined
  readonly isRoot: boolean
  /** The turn was cancelled. */
  readonly aborted: boolean
  /** The user stopped this design tree (the integrator's design-stop predicate). */
  readonly stopped: boolean
  /** The organisation checkpoint reached the lead. */
  readonly checkpointDelivered: boolean
  /** Consequential design work happened after the lead saw its checkpoint. */
  readonly workAfterCheckpoint: boolean
  /** Design work happened since the last delivery check (a new scope). */
  readonly unchecked: boolean
  /** An outcome was written after the last design work: the delivery review check owns it. */
  readonly outcomeAfterWork: boolean
  /** A helper of the conversation is still working, or a dispatch is in flight: the lead is waiting, not delivering. */
  readonly waiting: boolean
  /** Delivery checks already made in this conversation. */
  readonly checks: number
  /** Review kinds a review this conversation opened after the last design work covers. */
  readonly covered: ReadonlySet<ReviewKind>
  /** Reviews this conversation opened at all (the lead or the host). */
  readonly ownReviews: number
  /** The host's one review attempt of this conversation was already made. */
  readonly attempted: boolean
  /** The lead recorded its organisation decision (`team ledger add strategy`) after the checkpoint. */
  readonly decided: boolean
  /** The user switched Agent Teams off for this conversation. */
  readonly teamsOff: boolean
}

export type SurfaceWhy = 'attempted' | 'decided' | 'teams-off' | 'own-reviews'
export type DeliveryVerdict =
  | { act: 'none'; why: 'mode' | 'preset' | 'not-root' | 'aborted' | 'stopped' | 'no-checkpoint' | 'no-work'
      | 'outcome' | 'before-checkpoint' | 'waiting' | 'covered' | 'checks' }
  | { act: 'start'; kinds: ReviewKind[] }
  | { act: 'surface'; missing: ReviewKind[]; why: SurfaceWhy }

/**
 * The delivery decision. Nothing for simple work, for helpers, outside Autonomous mode, for a cancelled turn or a
 * stopped tree, while the lead waits on its helpers, after a written outcome, or when reviews started after the last
 * design work cover it. Otherwise once per scope (at most `MAX_DELIVERY_CHECKS` per conversation): the host starts
 * fresh optical and mission reviews when the conversation never opened one, the lead recorded no decision, Agent Teams
 * is on and the host's one attempt is unused; else the unreviewed scope is named to the lead for its answer.
 */
export function deliveryDecision(f: DeliveryFacts): DeliveryVerdict {
  if (f.mode !== 'autonomous') return { act: 'none', why: 'mode' }
  if (f.preset !== LEAD_PRESET) return { act: 'none', why: 'preset' }
  if (!f.isRoot) return { act: 'none', why: 'not-root' }
  if (f.aborted) return { act: 'none', why: 'aborted' }
  if (f.stopped) return { act: 'none', why: 'stopped' }
  if (!f.checkpointDelivered) return { act: 'none', why: 'no-checkpoint' }
  if (!f.unchecked) return { act: 'none', why: 'no-work' }
  if (f.outcomeAfterWork) return { act: 'none', why: 'outcome' }
  if (!f.workAfterCheckpoint) return { act: 'none', why: 'before-checkpoint' }
  if (f.waiting) return { act: 'none', why: 'waiting' }
  const missing = REVIEW_KINDS.filter(kind => !f.covered.has(kind))
  if (missing.length === 0) return { act: 'none', why: 'covered' }
  if (f.checks >= MAX_DELIVERY_CHECKS) return { act: 'none', why: 'checks' }
  if (f.teamsOff) return { act: 'surface', missing, why: 'teams-off' }
  if (f.decided) return { act: 'surface', missing, why: 'decided' }
  if (f.attempted) return { act: 'surface', missing, why: 'attempted' }
  if (f.ownReviews > 0) return { act: 'surface', missing, why: 'own-reviews' }
  return { act: 'start', kinds: missing }
}

/** One review the host started. */
export interface StartedReview { readonly kind: ReviewKind; readonly review: string; readonly name: string }
/** One review the host could not start, with the concrete reason sentence. */
export interface UnstartedReview { readonly kind: ReviewKind; readonly reason: string }

const opening = (work: string): string => 'OS Optics delivery check (once for this work): you are about to finish after '
  + `consequential design work (last: ${work}) that no independent review of this conversation covers. A design `
  + "helper's work is not a review."

const COMMISSION = (kinds: readonly ReviewKind[]): string => `- Or commission ${kinds.length > 1 ? 'them' : 'it'} yourself: `
  + kinds.map(kind => `\`os-optics-kit team review start ${kind}\``).join(' and ') + ', then `subagent` with '
  + '`agent_preset: "os-optics-staff"` and only the returned prompt, one fresh helper per review.'

const SURFACE = '- In your answer, state the unreviewed scope apart from the physical results, and never call the work '
  + 'reviewed.'

function missingText(missing: readonly ReviewKind[], ownReviews: boolean): string {
  return missing.map(kind => `no ${kind} review${ownReviews ? ' started after the last design work' : ''}`).join('; ')
}

/** Why the host starts nothing for a `surface` verdict. */
export function surfaceReason(why: SurfaceWhy): string {
  switch (why) {
    case 'teams-off': return 'Agent Teams is off for this conversation, so OS Optics starts no helper'
    case 'decided': return 'you recorded your decision (`team ledger add strategy`), so OS Optics starts no helper'
    case 'attempted': return 'OS Optics already made its one review attempt in this conversation'
    case 'own-reviews': return 'you organise this conversation\'s reviews yourself, so OS Optics starts no helper'
  }
}

/** The notice for a `surface` verdict: the unreviewed scope, why nothing was started, and what to say. */
export function surfaceText(work: string, missing: readonly ReviewKind[], why: SurfaceWhy, ownReviews: boolean): string {
  const lines = [
    opening(work),
    `Unreviewed: ${missingText(missing, ownReviews)}. ${surfaceReason(why)[0]!.toUpperCase()}${surfaceReason(why).slice(1)}.`,
    SURFACE,
  ]
  if (why !== 'teams-off') lines.push(COMMISSION(missing))
  return lines.join('\n')
}

/** The notice after a `start` verdict: what was started, what could not be and why, and what to say meanwhile. */
export function startedText(work: string, started: readonly StartedReview[], unstarted: readonly UnstartedReview[]): string {
  const lines = [opening(work)]
  if (started.length > 0) {
    lines.push(`So OS Optics started independent reviews of the design as it stands: ${started.map(s =>
      `${s.kind} review ${s.review} by \`${s.name}\``).join(', ')} (each an os-optics-staff helper with its own fresh `
      + "context and only the Kit's review brief).")
    lines.push(`- Their results come to you when they finish; \`send_message\` to ${started.map(s => s.name).join(' or ')} `
      + 'reaches them meanwhile.')
    lines.push('- Until their final judgements are in, state the physical results as they are and say the independent '
      + 'reviews are still running; never call the work reviewed before then.')
  }
  for (const miss of unstarted) {
    lines.push(`- Not started: the ${miss.kind} review (${miss.reason}). Until it exists, state it as unreviewed scope `
      + 'apart from the physical results.')
  }
  if (started.length === 0) {
    lines.push('Nothing was started, and OS Optics will not try again in this conversation.')
    lines.push(SURFACE)
    lines.push(COMMISSION(unstarted.map(miss => miss.kind)))
  } else {
    lines.push('You keep strategic control. OS Optics starts no other helper in this conversation.')
  }
  return lines.join('\n')
}

/** The notice summary (`source.summary`); after a restart it tells whether the host made its attempt. */
export function deliverySummary(started: number, attempted: boolean, missing: readonly ReviewKind[]): string {
  if (started > 0) return `Delivery check: reviews started (${started})`
  if (attempted) return `Delivery check: no review started (${missing.join(', ')})`
  return `Delivery check: unreviewed scope (${missing.join(', ')})`
}

/** Whether a stored delivery notice records a host attempt (started or tried). */
export function summaryAttempted(summary: unknown): boolean {
  return typeof summary === 'string' && /^Delivery check: (reviews started|no review started)/.test(summary)
}

/** The Session's own Agent Teams selection: false only when the last `team/mode` event says off. */
export function teamsSwitchedOff(events: readonly { readonly type: string; readonly data?: unknown }[]): boolean {
  let enabled: boolean | undefined
  for (const event of events) {
    if (event.type === 'team/mode') enabled = (event.data as { enabled?: unknown } | undefined)?.enabled === true
  }
  return enabled === false
}
