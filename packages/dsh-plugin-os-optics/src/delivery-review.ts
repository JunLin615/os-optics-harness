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
  /**
   * Review kinds that are covered: the Kit's own `team status` shows a review of that kind this conversation (bound: its
   * design, on the bound working copy's branch) started after its last design work, finished (`final`), independent,
   * with no Project change (or, when the Kit gives no valid count of those, no commit) and no mandate change since it
   * started (`reviewCoverage`). Opening a review covers nothing.
   */
  readonly covered: ReadonlySet<ReviewKind>
  /** Only the requested kinds can trigger work. Coverage remains evidence of completed reviews alone. */
  readonly required?: readonly ReviewKind[]
  /** Reviews this conversation opened at all (the lead or the host). */
  readonly ownReviews: number
  /** The host's one review attempt of this conversation was already made. */
  readonly attempted: boolean
  /** The lead recorded its organisation decision (`team ledger add strategy`) after the checkpoint. */
  readonly decided: boolean
  /** The user switched Agent Teams off for this conversation. */
  readonly teamsOff: boolean
  /**
   * The lead's final answer of this turn already says plainly that the work was not independently reviewed
   * (`statesUnreviewed`): a notice that only names the scope would make the user read a second message saying it again.
   */
  readonly stated: boolean
}

export type SurfaceWhy = 'attempted' | 'decided' | 'teams-off' | 'own-reviews'
export type DeliveryVerdict =
  | { act: 'none'; why: 'mode' | 'preset' | 'not-root' | 'aborted' | 'stopped' | 'no-checkpoint' | 'no-work'
      | 'outcome' | 'before-checkpoint' | 'waiting' | 'covered' | 'checks' | 'stated' }
  | { act: 'start'; kinds: ReviewKind[] }
  | { act: 'surface'; missing: ReviewKind[]; why: SurfaceWhy }

/**
 * The delivery decision. Nothing for simple work, for helpers, outside Autonomous mode, for a cancelled turn or a
 * stopped tree, while the lead waits on its helpers, after a written outcome, or when reviews started after the last
 * design work cover it. Otherwise once per scope (at most `MAX_DELIVERY_CHECKS` per conversation): the host starts
 * fresh optical and mission reviews when the conversation never opened one, the lead recorded no decision, Agent Teams
 * is on and the host's one attempt is unused; else the unreviewed scope is named to the lead for its answer, unless
 * that answer already states it (`stated`: no notice; a start still acts, the reviews are the point of it).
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
  const missing = (f.required ?? REVIEW_KINDS).filter(kind => !f.covered.has(kind))
  if (missing.length === 0) return { act: 'none', why: 'covered' }
  if (f.checks >= MAX_DELIVERY_CHECKS) return { act: 'none', why: 'checks' }
  const surface = (why: SurfaceWhy): DeliveryVerdict => (f.stated ? { act: 'none', why: 'stated' } : { act: 'surface', missing, why })
  if (f.teamsOff) return surface('teams-off')
  if (f.decided) return surface('decided')
  if (f.attempted) return surface('attempted')
  if (f.ownReviews > 0) return surface('own-reviews')
  return { act: 'start', kinds: missing }
}

/**
 * Plain statements that the work was not independently reviewed, in English and Chinese, built from the phrasings of
 * the kit#216 trial answers (harness#58). Deliberately small and conservative: only a clear statement counts, never a
 * mention of reviews in general, a plan to review, or a denial or overclaim of review ("no unreviewed scope", "none of
 * it is unreviewed", "previously unreviewed, now reviewed", "no independent review issues", 没有未经评审的部分,
 * 未经评审的部分为零). When unsure, an answer does not count as stated: the notice then names the scope once more.
 */
// English: not after a negation earlier in the same clause ("no part of the design is unreviewed", "none of it is
// unreviewed", "nothing is unreviewed"), nor after "previously" ("previously unreviewed, now reviewed").
const EN = (pattern: string): RegExp => new RegExp('(?<!\\b(?:no|nothing|none|neither|nor)\\b[^.;:!?\\n]*)'
  + '(?<!\\b(?:previously|earlier|formerly|initially|originally)\\s+(?:\\w+\\s+){0,3})' + pattern, 'i')
// Chinese: not after a negation (没有未经评审的部分, 不存在未经独立评审的内容, 不是未经评审的草稿), nor when the clause says
// the unreviewed part is zero or absent (未经评审的部分为零).
const ZH = (pattern: string): RegExp => new RegExp('(?<!(?:没有|不存在|并无|无|不是|并非)(?:任何|一点|一处|一项)?)'
  + pattern + '(?![^，。；：！？,.;:!?\\n]*(?:为\\s*(?:零|0|〇)|不存在))')
const STATED_UNREVIEWED: readonly RegExp[] = Object.freeze([
  // "not independently reviewed", "has not been independently reviewed", "is not yet independently reviewed"
  EN(String.raw`\bnot\s+(?:yet\s+)?(?:been\s+)?independently\s+reviewed\b`),
  // "wasn't independently reviewed", "hasn't been independently reviewed"
  EN(String.raw`\b(?:is|are|was|were|has|have)n[’']t\s+(?:yet\s+)?(?:been\s+)?independently\s+reviewed\b`),
  // "unreviewed"
  EN(String.raw`\bunreviewed\b`),
  // "no independent review", "without an independent optical review"; not "no independent review issues"
  EN(String.raw`\b(?:no|without(?:\s+an?|\s+any)?)\s+independent\s+(?:(?:optical|mission)\s+(?:(?:or|and)\s+)?)*reviews?\b`
    + String.raw`(?!\s+(?:issues?|findings?|problems?|concerns?|comments?|objections?|remarks?)\b)`),
  // 未经独立评审, 未做独立评审, 没有经过独立的光学评审, 尚未进行独立审查
  ZH('(?:未经|未做|未进行|尚未(?:进行|经过)?|没有经过|没有进行|没有做|没经过)过?(?:任何)?独立的?[\\u4e00-\\u9fff]{0,4}?(?:评审|审查|审核|复核)'),
  // 未经评审, 没有经过评审
  ZH('(?:未经|未做|未进行|没有经过)过?(?:任何)?(?:评审|审查)'),
  // 没有经过独立 (…评审, …审查: the statement is already made)
  ZH('没有经过独立'),
])

/** Whether an answer already states plainly that the work was not independently reviewed (`STATED_UNREVIEWED`). */
export function statesUnreviewed(answer: string): boolean {
  return STATED_UNREVIEWED.some(pattern => pattern.test(answer))
}

/** One row of `os-optics-kit team status` `observations.reviews` (the fields this module reads; all untrusted). */
export interface KitReviewRow {
  readonly id?: unknown
  readonly kind?: unknown
  readonly stage?: unknown
  readonly started_by?: { readonly root?: unknown; readonly design?: unknown } | null
  readonly independent?: unknown
  readonly problems?: unknown
  readonly commits_since_start?: unknown
  /** How many of `commits_since_start` changed the Project (their Project hash differs from `basis.project_hash`);
   *  absent on Kits that do not count it. The others changed only records (reports, ledger entries, diagnostics). */
  readonly project_changes_since_start?: unknown
  /** True when the newest node holds the reviewed Project, also after a change that was undone (then
   *  `project_changes_since_start` stays above 0). Absent on Kits that do not compare it. */
  readonly head_is_reviewed_project?: unknown
  readonly mandate_changes_since_start?: unknown
  /** The ids of those mandate changes (ledger entries). */
  readonly mandate_changes?: unknown
  /** `invalid`: a brief or judgement of this review no longer matches the hash the Kit recorded for it. Every other value
   *  (`changed` compares the caller's input folder, not the design) says nothing against the review. Absent on older Kits. */
  readonly input_state?: unknown
  /** What the review covers (the Kit's `team review start` record): the branch (the solution's name; null = the
   *  baseline of a binding made before solutions, the solution `main`), its head node at the start, and that node's
   *  Project hash. Absent or null on older records. */
  readonly basis?: { readonly branch?: unknown; readonly node?: unknown; readonly project_hash?: unknown } | null
}

/** What a bound conversation delivers: its requirement (`design`) and solution (`variant`; absent = the baseline of a
 *  binding made before solutions, the solution `main`). */
export interface ReviewScope {
  readonly design: string
  readonly variant?: string | undefined
}

/** The baseline's name as a solution: a review basis without a branch and a binding without a solution both mean it. */
const BASELINE = 'main'
const solutionName = (branch: unknown): string => (typeof branch === 'string' && branch !== '' ? branch : BASELINE)

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

const copyName = (solution: string): string => `solution ${solution}`

/**
 * The design changes since a review started: the commits that changed the Project when the Kit counts them
 * (`project_changes_since_start` is a count), else every commit (`commits_since_start`, an earlier Kit or a Project the
 * Kit could not read). None when the newest version is the reviewed Project again: a change that was tried and undone.
 * Undefined when neither is a count: the record lacks the evidence.
 */
function designChanges(row: KitReviewRow): number | undefined {
  if (row.head_is_reviewed_project === true && count(row.project_changes_since_start) !== undefined) return 0
  return count(row.project_changes_since_start) ?? count(row.commits_since_start)
}

/**
 * Why a finished review row of the bound requirement does not apply to the solution `scope` names (undefined: it
 * applies): no recorded basis (recorded before review scopes) or another solution.
 */
function scopeGap(row: KitReviewRow, kind: ReviewKind, scope: ReviewScope): string | undefined {
  const id = String(row.id)
  const basis = row.basis
  const wanted = solutionName(scope.variant)
  if (basis === null || basis === undefined || typeof basis !== 'object' || Array.isArray(basis)) {
    return `${kind} review ${id} records no review basis (recorded before review scopes): it is not counted for ${copyName(wanted)}`
  }
  const branch = solutionName(basis.branch)
  if (branch !== wanted) return `${kind} review ${id} reviewed ${copyName(branch)}, not ${copyName(wanted)}: not counted`
  if (typeof basis.node !== 'string' || basis.node === '') {
    return `${kind} review ${id} started before ${copyName(wanted)} had a committed version: commit it, then a new review can cover it; not counted`
  }
  return undefined
}

/**
 * The rows of one review kind as `reviewCoverage` sorts them: all of them, this conversation's (bound: the bound
 * design's), those that can count (final, independent, inputs intact, the Kit's counts present) and of those the ones of
 * the bound solution (`scoped`), in the Kit's order (oldest first).
 */
function countedRows(rows: readonly unknown[], kind: ReviewKind, root: string, scope?: ReviewScope):
{ everyone: KitReviewRow[]; mine: KitReviewRow[]; good: KitReviewRow[]; scoped: KitReviewRow[] } {
  const everyone = rows.filter((row): row is KitReviewRow => row !== null && typeof row === 'object' && !Array.isArray(row)
    && (row as KitReviewRow).kind === kind)
  const mine = everyone.filter(row => (scope === undefined
    ? typeof row.started_by?.root === 'string' && row.started_by.root === root
    : typeof row.started_by?.design === 'string' && row.started_by.design === scope.design))
  const good = mine.filter(row => row.stage === 'final' && row.independent === true && row.input_state !== 'invalid'
    && designChanges(row) !== undefined && count(row.mandate_changes_since_start) !== undefined)
  const scoped = scope === undefined ? good : good.filter(row => scopeGap(row, kind, scope) === undefined)
  return { everyone, mine, good, scoped }
}

/**
 * Which review kinds the Kit's record covers for conversation `root`, and the unreviewed scope of the others. A kind is
 * covered only by a row whose `stage` is `final`, that the Kit judged `independent` (one fresh staff writer per review,
 * not the starter: a reviewer reused for both kinds or the lead's own review is not), that still covers the design, and
 * that was not already open at the conversation's last design work (`atWork`: uncommitted work such as an optimisation
 * run is not in the Kit's counts), and whose brief and judgements are still the recorded ones (`input_state`). The rule for "still covers the design" is the one the Kit documents for `team
 * status` and the workspace script `outcome.py` applies to a delivery: `project_changes_since_start == 0` when that
 * field is a valid count (or the newest version is the reviewed Project again, `head_is_reviewed_project`), else `commits_since_start == 0`, and `mandate_changes_since_start == 0`. A commit that kept
 * the reviewed Project (a report, a ledger entry, a diagnostic variant's record) therefore does not stale a review; such
 * commits are returned apart (`records`, "records changed after review") and only for a kind that is not covered.
 *
 * Whose rows count: unbound, the rows this conversation started (`started_by.root`, root only). Bound (`scope`), the
 * rows of the bound design (`started_by.design`), by any of its conversations (a deliberate continuation of unchanged
 * reviewed work passes), and only when the row's `basis` names a node on the bound working copy's own branch (a variant
 * never inherits its baseline's reviews; a row without basis is listed as unreviewed scope). `commits_since_start`
 * counts the commits on that branch.
 * `rows === null` (the record could not be read): nothing is covered.
 */
export function reviewCoverage(rows: readonly unknown[] | null, root: string, atWork: ReadonlySet<string> = new Set(),
                               scope?: ReviewScope, required: readonly ReviewKind[] = REVIEW_KINDS):
{ covered: Set<ReviewKind>; gaps: string[]; records: string[] } {
  const covered = new Set<ReviewKind>()
  const gaps: string[] = []
  const records: string[] = []
  if (rows === null) {
    return { covered, gaps: ['the team record could not be read (os-optics-kit team status failed)'], records }
  }
  for (const kind of required) {
    const { everyone, mine, good, scoped } = countedRows(rows, kind, root, scope)
    const fresh = scoped.filter(row => designChanges(row) === 0 && count(row.mandate_changes_since_start) === 0
      && !atWork.has(String(row.id)))
    if (fresh.length > 0) { covered.add(kind); continue }
    const id = (row: KitReviewRow): string => String(row.id)
    for (const row of good) {
      const outside = scope === undefined ? undefined : scopeGap(row, kind, scope)
      if (outside !== undefined) { gaps.push(outside); continue }
      const later = designChanges(row)!
      const commits = count(row.commits_since_start)
      const kept = commits === undefined ? 0 : commits - later
      const changed = count(row.mandate_changes_since_start)!
      if (later > 0) gaps.push(`${later} design commit(s) after ${kind} review ${id(row)}`)
      if (changed > 0) gaps.push(`the mandate changed after ${kind} review ${id(row)} (${changed} change(s))`)
      if (later === 0 && changed === 0) gaps.push(`${kind} review ${id(row)} was started before the last design work`)
      if (kept > 0) records.push(`${kept} commit(s) after ${kind} review ${id(row)}`)
    }
    for (const row of everyone) {
      if (mine.includes(row) || good.length > 0) continue
      if (scope !== undefined) {
        const other = row.started_by?.design
        gaps.push(typeof other === 'string' && other !== ''
          ? `${kind} review ${id(row)} belongs to another requirement; not counted`
          : `${kind} review ${id(row)} was started without an attested requirement; not counted`)
        continue
      }
      const other = row.started_by?.root
      gaps.push(typeof other === 'string' && other !== ''
        ? `${kind} review ${id(row)} belongs to another conversation; not counted`
        : `${kind} review ${id(row)} was started by an unknown conversation; not counted`)
    }
    if (everyone.length === 0) gaps.push(`no ${kind} review`)
    for (const row of mine) {
      if (good.includes(row)) continue
      const problems = Array.isArray(row.problems) ? row.problems.filter(p => typeof p === 'string').join(', ') : ''
      if (row.stage !== 'final') gaps.push(`${kind} review ${id(row)} not finished (${String(row.stage)})`)
      else if (row.independent === false) gaps.push(`${kind} review ${id(row)} not independent (${problems})`)
      else if (row.input_state === 'invalid') gaps.push(`${kind} review ${id(row)}: its brief or a judgement changed after it was recorded (os-optics-kit team review audit ${id(row)}); not counted`)
      else if (row.independent === true) gaps.push(`${kind} review ${id(row)}: the team record lacks the evidence that it covers this design and mandate`)
      else gaps.push(`${kind} review ${id(row)}: the record lacks the evidence of who wrote it (${problems || 'unattested'})`)
    }
  }
  return { covered, gaps, records }
}

// ---- review coverage before the answer (harness#163, kit#229 item 4)

export const COVERAGE_KIND = 'os-optics-review-coverage'
/** Coverage notices per conversation: one per change of what the reviews cover, never one per commit. */
export const MAX_COVERAGE_NOTICES = 4

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** What the finished reviews cover and which later changes they do not, before the lead's final answer. */
    'os-optics-review-coverage': { kind: 'os-optics-review-coverage'; form: 'notice'; summary: string }
  }
}

/**
 * What the newest counted review of one kind covers (`coverageReport`), its later changes sorted by what they change:
 * - **prescription**: commits on the reviewed solution whose Project differs from the reviewed one (the Kit's
 *   `project_changes_since_start`; on an older Kit every commit). They stale the review.
 * - **criteria**: ledger entries that change what the design must achieve (requirement, user change, constraint,
 *   criterion; the Kit's `mandate_changes`). They stale the review.
 * - **records**: commits that kept the reviewed Project (reports, ledger entries, diagnostics). They do not.
 * - **studies**: side studies (tolerance, sensitivity, DFX, CAD export or Kit `study` runs) the host saw after the
 *   review finished. They change no Project by themselves and do not stale it, but their conclusions are not reviewed.
 */
export interface CoverageEntry {
  readonly kind: ReviewKind
  /** The newest finished review of this kind that can count here; undefined: none (`gaps` says why). */
  readonly review?: string
  readonly solution?: string
  readonly node?: string
  /** It covers the design now (the rule `reviewCoverage` applies). */
  readonly covers: boolean
  readonly prescription: number
  /** The newest version is the reviewed Project again (a change tried and undone). */
  readonly restored: boolean
  readonly criteria: number
  readonly criteriaIds: readonly string[]
  readonly records: number
  /** Undefined when the host cannot tell (the review finished before an app restart). */
  readonly studies: number | undefined
  /** Design work came after its start that the Kit's counts do not show (not committed: an optimisation run, a study). */
  readonly uncommitted: boolean
  readonly gaps: readonly string[]
}

/**
 * Per required kind, what its newest counted review covers and what came after it (`CoverageEntry`), from the same rows
 * and by the same rule as `reviewCoverage`. `studiesAfter(id)`: the side studies the host saw after review `id`
 * finished, undefined when unknown.
 */
export function coverageReport(rows: readonly unknown[], root: string, atWork: ReadonlySet<string>, scope: ReviewScope | undefined,
                               required: readonly ReviewKind[], studiesAfter: (review: string) => number | undefined): CoverageEntry[] {
  const coverage = reviewCoverage(rows, root, atWork, scope, required)
  return required.map((kind): CoverageEntry => {
    const covers = coverage.covered.has(kind)
    const { scoped } = countedRows(rows, kind, root, scope)
    // A covering kind is described by its newest review that covers; any other by its newest counted review.
    const row = (covers ? scoped.filter(r => designChanges(r) === 0 && count(r.mandate_changes_since_start) === 0
      && !atWork.has(String(r.id))) : scoped).at(-1)
    if (row === undefined) {
      return { kind, covers, prescription: 0, restored: false, criteria: 0, criteriaIds: [], records: 0, studies: undefined,
               uncommitted: false, gaps: coverage.gaps.filter(gap => gap.includes(`${kind} review`)) }
    }
    const id = String(row.id)
    const prescription = designChanges(row)!
    const commits = count(row.commits_since_start)
    const projectChanges = count(row.project_changes_since_start)
    const records = commits === undefined ? 0 : Math.max(0, commits - (projectChanges ?? prescription))
    const criteria = count(row.mandate_changes_since_start)!
    const ids = Array.isArray(row.mandate_changes) ? row.mandate_changes.filter((e): e is string => typeof e === 'string') : []
    const basis = row.basis ?? undefined
    return {
      kind, review: id, solution: solutionName(basis?.branch),
      ...(typeof basis?.node === 'string' && basis.node !== '' ? { node: basis.node } : {}),
      covers, prescription, restored: row.head_is_reviewed_project === true && (projectChanges ?? 0) > 0,
      criteria, criteriaIds: ids, records, studies: studiesAfter(id),
      uncommitted: !covers && prescription === 0 && criteria === 0 && atWork.has(id), gaps: [],
    }
  })
}

/** Whether an entry has nothing to say beyond "covered, nothing after it". */
const quiet = (entry: CoverageEntry): boolean => entry.review !== undefined && entry.covers && entry.records === 0
  && (entry.studies ?? 0) === 0 && entry.prescription === 0 && entry.criteria === 0

/** Whether a report is news on its own: some kind is not covered, or something came after a covering review. */
export function coverageNews(entries: readonly CoverageEntry[]): boolean {
  return entries.some(entry => !quiet(entry))
}

/**
 * The notice summary, which is also what the host compares: per kind, the review and whether it covers, and which
 * classes of later change exist (never their counts, so further commits of a class already named are no news).
 */
export function coverageSummary(entries: readonly CoverageEntry[]): string {
  return 'Review coverage: ' + entries.map((entry) => {
    if (entry.review === undefined) return `${entry.kind} none counted`
    const after = [entry.prescription > 0 ? 'prescription' : '', entry.criteria > 0 ? 'criteria' : '',
                   entry.uncommitted ? 'uncommitted work' : '', entry.records > 0 ? 'records' : '', (entry.studies ?? 0) > 0 ? 'side studies' : '']
      .filter(Boolean)
    return `${entry.kind} ${entry.review} ${entry.covers ? 'covers' : 'stale'}${after.length > 0 ? ` (${after.join(', ')})` : ''}`
  }).join('; ')
}

/**
 * Whether the lead's final answer takes up a coverage notice it received (`summary`): it names one of the reviews in it,
 * states unreviewed scope (`statesUnreviewed`) or speaks of review at all. Deliberately loose: it only decides whether
 * the host logs an answer that ignored the notice (harness#170), never whether a notice is sent.
 */
export function answersCoverage(answer: string, summary: string): boolean {
  if (statesUnreviewed(answer) || /\breview|评审|审查|复核/i.test(answer)) return true
  // Review ids are the Kit's (R1, R12): no pattern characters, matched as whole words.
  const ids = [...summary.matchAll(/\b(?:optical|mission) (R\d+) (?:covers|stale)\b/g)].map(match => match[1]!)
  return ids.some(id => new RegExp(`(?<![\\w-])${id}(?![\\w-])`).test(answer))
}

/**
 * The notice the lead gets before its final answer when what its reviews cover changed: which review covered which basis
 * node, the later changes by class, and how to use it in the one answer it writes. `commission` is false when the lead
 * recorded its organisation decision or Agent Teams is off (then nothing is offered to start).
 */
export function coverageText(entries: readonly CoverageEntry[], commission: boolean): string {
  const lines = ['OS Optics review coverage (facts from the Kit\'s team record for your final answer; nothing was started):']
  const stale: ReviewKind[] = []
  for (const entry of entries) {
    if (entry.review === undefined) {
      stale.push(entry.kind)
      lines.push(`- ${entry.kind}: no finished independent review counts here${entry.gaps.length > 0 ? ` (${entry.gaps.slice(0, 3).join('; ')})` : ''}.`)
      continue
    }
    const name = `${entry.kind} review ${entry.review}`
    const basis = `reviewed solution ${entry.solution}${entry.node === undefined ? '' : ` at node ${entry.node}`}`
    const staled: string[] = []
    if (entry.prescription > 0) staled.push(`${entry.prescription} prescription change(s) (the Project changed)`)
    if (entry.criteria > 0) {
      staled.push(`${entry.criteria} criterion change(s)${entry.criteriaIds.length > 0 ? ` (${entry.criteriaIds.slice(0, 6).join(', ')})` : ''}`
        + ' (a requirement, user change, constraint or criterion entry)')
    }
    if (entry.uncommitted) staled.push('design work that is not committed, so the Kit\'s counts do not show what it changed')
    if (entry.covers) {
      lines.push(`- ${name} ${basis} and covers the design as it stands.`)
    } else {
      stale.push(entry.kind)
      lines.push(`- ${name} ${basis}. After it: ${staled.length > 0 ? staled.join('; ') : 'changes the record cannot place'}`
        + ', so it does not cover the newest version.')
    }
    if (entry.restored) lines.push(`  The newest version is the reviewed Project again (a change after ${name} was undone).`)
    if (entry.records > 0) {
      lines.push(`  Record-only edits after it: ${entry.records} commit(s) that kept the reviewed Project (reports, ledger `
        + 'entries, diagnostics); they do not change what it covers.')
    }
    if ((entry.studies ?? 0) > 0) {
      lines.push(`  Side studies after it: ${entry.studies} study run(s) (tolerance, sensitivity, DFX, CAD export or a Kit `
        + 'study); they do not change what it covers, but their conclusions were not reviewed.')
    }
  }
  lines.push('- Write one final answer with this in it: which results each review covers, and the later changes and side-study '
    + 'conclusions above as unreviewed, apart from the physical results. Never call uncovered work reviewed, and do not '
    + 'add a separate note about review after your answer.')
  if (commission && stale.length > 0) {
    lines.push('- Or have the newest version reviewed first: ' + stale.map(kind => `\`os-optics-kit team review start ${kind}\``).join(' and ')
      + ', then `subagent` with `agent_preset: "os-optics-staff"` and only the returned prompt, one fresh helper per review; '
      + 'answer once their results are in.')
  }
  return lines.join('\n')
}

/** One review the host started. */
export interface StartedReview { readonly kind: ReviewKind; readonly review: string; readonly name: string }
/** One review the host could not start, with the concrete reason sentence. */
export interface UnstartedReview { readonly kind: ReviewKind; readonly reason: string }

/** @param work - the last design step, named neutrally without its outcome (team-observer `Signal.step`: "a sweep run"). */
const opening = (work: string): string => 'OS Optics delivery check (once for this work): you are about to finish after '
  + `consequential design work (last: ${work}) that no independent review of this conversation covers. A design `
  + "helper's work is not a review."

const COMMISSION = (kinds: readonly ReviewKind[]): string => `- Or commission ${kinds.length > 1 ? 'them' : 'it'} yourself: `
  + kinds.map(kind => `\`os-optics-kit team review start ${kind}\``).join(' and ') + ', then `subagent` with '
  + '`agent_preset: "os-optics-staff"` and only the returned prompt, one fresh helper per review.'

/** The notice comes after the lead wrote its answer: it asks for an addition, never a second answer. */
const ADD_SCOPE = '- Your answer stands: add only one or two sentences that state this unreviewed scope apart from the '
  + 'physical results (do not repeat the answer), and never call the work reviewed.'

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

/**
 * The notice for a `surface` verdict: the unreviewed scope, why nothing was started, and the one or two sentences to
 * add to the answer the lead already wrote. `gaps` (from `reviewCoverage`) names the scope concretely when the Kit's
 * record was consulted; `records` (also from it) names, on a line of its own, the commits after an uncovering review
 * that kept its reviewed Project: they are not unreviewed design. A lead that recorded its organisation decision
 * (`decided`, e.g. "lead alone" for a quick feasibility answer) or whose user switched Agent Teams off is not pushed to
 * commission reviews.
 */
export function surfaceText(work: string, missing: readonly ReviewKind[], why: SurfaceWhy, ownReviews: boolean,
                            gaps?: readonly string[], records: readonly string[] = []): string {
  const scope = gaps !== undefined && gaps.length > 0 ? gaps.slice(0, 8).join('; ') : missingText(missing, ownReviews)
  const lines = [
    opening(work),
    `Unreviewed: ${scope}. ${surfaceReason(why)[0]!.toUpperCase()}${surfaceReason(why).slice(1)}.`,
  ]
  if (records.length > 0) lines.push(`Records changed after review (Project unchanged): ${records.slice(0, 8).join('; ')}.`)
  lines.push(ADD_SCOPE)
  if (why !== 'teams-off' && why !== 'decided') lines.push(COMMISSION(missing))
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
    lines.push(`- Not started: the ${miss.kind} review (${miss.reason}).${started.length === 0 ? ''
      : ' Until it exists, state it as unreviewed scope apart from the physical results.'}`)
  }
  if (started.length === 0) {
    lines.push('Nothing was started, and OS Optics will not try again in this conversation.')
    lines.push(ADD_SCOPE)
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
