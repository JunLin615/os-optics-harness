/**
 * The material of an independent review: what the run's own packets hold, what a provider's packet must satisfy before a
 * reviewer may read it, and what either one leaves out.
 */
import { canonicalDigest } from './canonical.ts'
import { DIGEST, READING_UNITS, type FrozenPackets, type JobKind, type ReviewCase, type ReviewKind, type RunManifest } from './contract.ts'

/** One settled numerical job, as its accepted terminal receipt left it. */
export interface Evidence {
  /** The event that names the result: a receipt, or the job when no usable receipt came. */
  readonly event: string
  readonly job: string
  readonly kind: JobKind
  /** `unknown`: the provider gave no usable final receipt. */
  readonly status: ReviewCase['status']
  readonly verified: boolean
  /** Accepted readings. Those of an unverified or unusable receipt never get here. */
  readonly readings: ReviewCase['readings']
}
export const ranked = (cut: readonly Evidence[]): Evidence[] => cut.filter(item => item.readings.length > 0)

export interface Material {
  readonly brief: string
  readonly manifest: RunManifest
  readonly cut: readonly Evidence[]
  readonly kind: ReviewKind
  readonly rules?: string
  readonly explanations?: string
  /** `Evidence.event`s with readings, best first. */
  readonly rank?: readonly string[]
  readonly spent: number | null
  readonly history: readonly unknown[]
}
export type Packets = Pick<FrozenPackets, 'initial' | 'disclosure'>

/** Evidence a complete first view needs and a packet may lack. */
export const PRESCRIPTIONS = 'prescriptions'
export const CONDITIONS = 'measurement conditions beyond field, axis and wavelength'
export const RESULTS = 'numerical results'
/** This runtime sees receipts, not design files, so its own packets always lack these two. */
export const RUNTIME_OMITS: readonly string[] = Object.freeze([PRESCRIPTIONS, CONDITIONS])
/** With no settled job, as always when nobody meters the work, there is no result to judge either. */
export const runtimeOmits = (cut: readonly Evidence[]): readonly string[] => cut.length === 0 ? [RESULTS, ...RUNTIME_OMITS] : RUNTIME_OMITS

/** Why no reviewer may read a packet. */
export class PacketError extends Error {}

/** The public limits of the run. */
const limitsOf = ({ capacity, budget_us, wall_limit_us, physical_cores }: RunManifest) => ({ capacity, budget_us, wall_limit_us, physical_cores })

/** The packets this runtime builds from its receipts. */
export function buildPackets(input: Material): Packets {
  // Aliases follow the readings and then the rest of the content, so no order, name or job number reaches the first view.
  const cases = input.cut.map(({ event, kind, status, verified, readings }) => ({ event, row: { kind, status, verified, readings } }))
    .map(item => ({ ...item, key: canonicalDigest(item.row.readings) + canonicalDigest(item.row) })).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  const alias = new Map(cases.map((item, i) => [item.event, `case-${i}`]))
  const initial = {
    brief: input.brief, constraints: limitsOf(input.manifest),
    raw: cases.map(item => ({ case: alias.get(item.event)!, ...item.row })), not_included: runtimeOmits(input.cut),
  }
  if (input.kind === 'optical') return { initial: { ...initial, technical_history: input.history } }
  return { initial, disclosure: {
    initial_sha256: canonicalDigest(initial), rules: input.rules, rank: input.rank!.map(event => alias.get(event)!),
    explanations: input.explanations, spent_us: input.spent,
  } }
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const only = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every(key => keys.includes(key))

/** Whether these are typed raw readings and nothing else, which is all that may cross into a blind packet. */
export function validReadings(rows: unknown): rows is ReviewCase['readings'] {
  const number = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value)
  return Array.isArray(rows) && rows.every((row: unknown) => isRecord(row)
    && only(row, ['quantity', 'unit', 'value', 'field', 'axis', 'wavelength_nm'])
    && typeof row.quantity === 'string' && Object.hasOwn(READING_UNITS, row.quantity)
    && row.unit === READING_UNITS[row.quantity as keyof typeof READING_UNITS]
    && (row.value === null || number(row.value))
    && (row.field === undefined || (Number.isSafeInteger(row.field) && row.field as number >= 0))
    && (row.axis === undefined || ['radial', 'perpendicular', 'x', 'y'].includes(row.axis as string))
    && (row.wavelength_nm === undefined || (number(row.wavelength_nm) && row.wavelength_nm as number > 0)))
}

/** Keys that would tell a blind reviewer what the team thinks, spent or did, at any depth. */
export const TELLING = /^(?:rules?|rank(?:ing|ed)?|explanations?|(?:technical_)?history|spent(?:_us)?|instance|actor|author|session|job)$/i
const ABSOLUTE_PATH = /(?:^|[^\w])\/+[^\s/"']+\/[^\s"']|(?:^|[^A-Za-z])[A-Za-z]:[\\/]|\\\\\w/

/** Every key and string inside a value. */
function* texts(value: unknown): Generator<{ key?: string; text?: string }> {
  if (typeof value === 'string') yield { text: value }
  else if (Array.isArray(value)) for (const item of value) yield* texts(item)
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) { yield { key }; yield* texts(item) }
}

/** What this runtime says beside a provider's packet, from its own record of the cut. */
export interface Supplement {
  readonly limits: ReturnType<typeof limitsOf>
  readonly cases: readonly Pick<ReviewCase, 'case' | 'kind' | 'status' | 'verified' | 'prescription' | 'conditions'>[]
  /** Jobs without readings that are no case of the packet. */
  readonly other_jobs: readonly Pick<Evidence, 'kind' | 'status' | 'verified'>[]
  /** The team's own, for an optical review. */
  readonly technical_history?: readonly unknown[]
}

/**
 * Check a provider's packets against the run's own record, and say what the reviewer still lacks.
 * @param names - identifiers of the run, its members and its posts, which a blind first view must not name.
 * @returns the runtime's supplement and the omissions. Throws a {@link PacketError} that says why no reviewer may read the packet.
 */
export function checkPackets(packets: FrozenPackets, input: Material, names: readonly string[]): { supplement: Supplement; omits: string[] } {
  const refuse = (why: string): never => { throw new PacketError(why) }
  const mission = input.kind === 'mission'
  const { initial, disclosure, receipts, evidence = {} } = packets
  if (mission !== (disclosure !== undefined)) refuse('it has the wrong stages')
  if (!isRecord(initial)) return refuse('its first view is not an object')
  if (!only(initial, ['brief', 'constraints', 'raw', ...(mission ? [] : ['technical_history'])])) refuse('its first view has an unexpected field')
  if (typeof initial.brief !== 'string' || initial.brief.trim() !== input.brief.trim()) refuse('it does not hold the original brief')
  const limits = limitsOf(input.manifest)
  if (isRecord(initial.constraints)) {
    for (const [key, value] of Object.entries(limits)) {
      if (Object.hasOwn(initial.constraints, key) && initial.constraints[key] !== value) refuse(`its limit ${key} is not the one of this run`)
    }
  }
  if (initial.technical_history !== undefined && !Array.isArray(initial.technical_history)) refuse('its technical history is not a list')
  if (!Array.isArray(initial.raw)) return refuse('it has no raw evidence')
  const raw = initial.raw as unknown as ReviewCase[]
  if (!isRecord(receipts) || Object.keys(receipts).length !== raw.length) return refuse('it does not say which receipt each case stands for')
  // Every stated field has to agree with the job its receipt names, so a case cannot say anything the run did not record.
  const stated = (['kind', 'status', 'verified'] as const).filter(key => raw.some(row => isRecord(row) && row[key] !== undefined))
  const items = new Map<string, Evidence>()
  let before = ''
  for (const [i, row] of raw.entries()) {
    if (!isRecord(row) || !only(row, ['case', 'kind', 'status', 'verified', 'readings', 'prescription', 'conditions'])
        || !validReadings(row.readings)) return refuse('a case is not neutral raw evidence')
    const place = canonicalDigest(row.readings)
    if (row.case !== `case-${i}` || place < before) refuse('its cases are not in the neutral order')
    before = place
    const item = Object.hasOwn(receipts, row.case) ? input.cut.find(known => known.event === receipts[row.case]) : undefined
    if (item === undefined || [...items.values()].includes(item)) return refuse('a case has no receipt of its own in the evidence cut')
    if (canonicalDigest(item.readings) !== place || stated.some(key => row[key] !== item[key])) refuse('a case is not what its receipt says')
    items.set(row.case, item)
  }
  const covered = new Set(items.values())
  const left = input.cut.filter(item => !covered.has(item))
  if (ranked(left).length > 0) refuse('it leaves out readings of the evidence cut')
  if (!isRecord(evidence) || !Object.entries(evidence).every(([name, value]) => items.has(name) && isRecord(value)
      && only(value, ['prescription', 'conditions']) && Object.values(value).every(isRecord))) return refuse('its evidence is not neutral data about its cases')

  const outcome = ({ kind, status, verified }: Evidence) => ({ kind, status, verified })
  const supplement: Supplement = {
    limits, cases: [...items].map(([name, item]) => ({ case: name, ...outcome(item), ...evidence[name] })),
    other_jobs: left.map(outcome).map(row => ({ row, key: canonicalDigest(row) })).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0).map(({ row }) => row),
    ...(mission ? {} : { technical_history: input.history }),
  }
  /** Whether a value says anything at all, at any depth. */
  const says = (value: unknown): boolean => typeof value === 'string' ? value.trim() !== ''
    : value !== null && typeof value === 'object' ? Object.values(value).some(says) : value !== null && value !== undefined
  const every = (key: 'prescription' | 'conditions'): boolean => raw.length > 0
    && raw.every(row => [row[key], evidence[row.case]?.[key]].some(value => isRecord(value) && says(value)))
  const omits = [...(raw.length === 0 ? [RESULTS] : []), ...(every('prescription') ? [] : [PRESCRIPTIONS]), ...(every('conditions') ? [] : [CONDITIONS])]
  if (!mission) return { supplement, omits }

  // The brief and the case names are as they should be. No other text may point at a case.
  const rest = { constraints: initial.constraints, raw: raw.map(({ case: _name, ...row }) => row), evidence: Object.values(evidence) }
  const statements = [input.rules!, input.explanations!].map(text => text.trim()).filter(text => text.length > 16)
  const words = names.filter(name => name.length > 3).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const identity = new RegExp(`(?<![\\w-])(?:(?:job|case)-\\d+${words.map(word => `|${word}`).join('')})(?![\\w-])`)
  for (const { key, text } of texts(rest)) {
    if (key !== undefined && TELLING.test(key)) refuse(`its first view has a field ${key}`)
    const written = key ?? text!
    if (identity.test(written) || ABSOLUTE_PATH.test(written)) refuse('its first view names a member, a job, a case or a path')
    if (statements.some(statement => written.includes(statement))) refuse('its first view holds the team\'s rules or explanations')
  }

  if (!isRecord(disclosure)) return refuse('its disclosure is not an object')
  if (!only(disclosure, ['initial_sha256', 'rules', 'rank', 'explanations', 'spent_us'])) refuse('its disclosure has an unexpected field')
  if (typeof disclosure.initial_sha256 !== 'string' || !DIGEST.test(disclosure.initial_sha256)
      || disclosure.initial_sha256 !== canonicalDigest(initial)) refuse('its disclosure belongs to another first view')
  if (disclosure.rules !== input.rules || disclosure.explanations !== input.explanations) refuse('its disclosure changes the rules or explanations')
  // Without a meter this run knows no spend. A provider may then state its own.
  if (input.spent === null ? disclosure.spent_us !== null && !Number.isSafeInteger(disclosure.spent_us) : disclosure.spent_us !== input.spent) {
    refuse('its disclosure does not state the spend at the cut')
  }
  const order = Array.isArray(disclosure.rank) ? disclosure.rank.map((name: string) => items.get(name)?.event) : []
  if (order.length !== input.rank!.length || order.some((event, i) => event !== input.rank![i])) refuse('its disclosure changes the ranking')
  return { supplement, omits }
}
