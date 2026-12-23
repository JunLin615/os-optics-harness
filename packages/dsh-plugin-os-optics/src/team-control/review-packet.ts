/**
 * The material of an independent review: what the run's own packets hold, what a provider's packet must satisfy before a
 * reviewer may read it, and what either one leaves out.
 */
import { canonicalDigest } from './canonical.ts'
import { DIGEST, READING_UNITS, type JobKind, type ReviewCase, type ReviewKind, type RunManifest } from './contract.ts'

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
export interface Packets { readonly initial: unknown; readonly disclosure?: unknown }

/** Evidence a complete first view needs and a packet may lack. */
export const PRESCRIPTIONS = 'prescriptions'
export const CONDITIONS = 'measurement conditions beyond field, axis and wavelength'
export const UNSUCCESSFUL = 'jobs without a result'
/** This runtime sees receipts, not design files, so its own packets always lack these two. */
export const RUNTIME_OMITS: readonly string[] = Object.freeze([PRESCRIPTIONS, CONDITIONS])

/** The packets this runtime builds from its receipts. */
export function buildPackets(input: Material): Packets {
  const { capacity, budget_us, wall_limit_us, physical_cores } = input.manifest
  // Aliases follow the content alone, so no order, name or job number reaches the first view.
  const cases = input.cut.map(({ event, kind, status, verified, readings }) => ({ event, row: { kind, status, verified, readings } }))
    .map(item => ({ ...item, key: canonicalDigest(item.row) })).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  const alias = new Map(cases.map((item, i) => [item.event, `case-${i}`]))
  const initial = {
    brief: input.brief, constraints: { capacity, budget_us, wall_limit_us, physical_cores },
    raw: cases.map(item => ({ case: alias.get(item.event)!, ...item.row })), not_included: RUNTIME_OMITS,
  }
  if (input.kind === 'optical') return { initial: { ...initial, technical_history: input.history } }
  return { initial, disclosure: {
    initial_sha256: canonicalDigest(initial), rules: input.rules, rank: input.rank!.map(event => alias.get(event)!),
    explanations: input.explanations, spent_us: input.spent,
  } }
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const only = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every(key => keys.includes(key))
const multiset = (rows: readonly unknown[]): string => canonicalDigest(rows.map(canonicalDigest).sort())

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
const TELLING = /^(?:rules?|rank(?:ing|ed)?|explanations?|(?:technical_)?history|spent(?:_us)?|instance|actor|author|session|job)$/i
const ABSOLUTE_PATH = /(?:^|[\s"'(=])(?:\/[^\s/"']+){2,}|\b[A-Za-z]:[\\/]/

/** Every key and string inside a value. */
function* texts(value: unknown): Generator<{ key?: string; text?: string }> {
  if (typeof value === 'string') yield { text: value }
  else if (Array.isArray(value)) for (const item of value) yield* texts(item)
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) { yield { key }; yield* texts(item) }
}

/**
 * Check a provider's packet against the run's own record, and say what it leaves out.
 * @param names - identifiers of the run, its members and its posts, which a blind first view must not name.
 * @returns the omissions. Throws an `Error` that says why no reviewer may read the packet.
 */
export function checkPackets(packets: Packets, input: Material, names: readonly string[]): string[] {
  const refuse = (why: string): never => { throw new Error(why) }
  const mission = input.kind === 'mission'
  const { initial, disclosure } = packets
  if (mission !== (disclosure !== undefined)) refuse('it has the wrong stages')
  if (!isRecord(initial)) return refuse('its first view is not an object')
  if (!only(initial, ['brief', 'constraints', 'raw', 'not_included', ...(mission ? [] : ['technical_history'])])) refuse('its first view has an unexpected field')
  if (typeof initial.brief !== 'string' || initial.brief.trim() !== input.brief.trim()) refuse('it does not hold the original brief')
  if (initial.constraints === undefined) refuse('it has no public limits')
  if (isRecord(initial.constraints)) {
    for (const key of ['capacity', 'budget_us', 'wall_limit_us', 'physical_cores'] as const) {
      if (Object.hasOwn(initial.constraints, key) && initial.constraints[key] !== input.manifest[key]) refuse(`its limit ${key} is not the one of this run`)
    }
  }
  if (!Array.isArray(initial.raw)) return refuse('it has no raw evidence')
  const raw = initial.raw as unknown as ReviewCase[]
  for (const row of raw) {
    if (!isRecord(row) || !only(row, ['case', 'kind', 'status', 'verified', 'readings', 'prescription', 'conditions'])
        || typeof row.case !== 'string' || !/^case-\d+$/.test(row.case) || !validReadings(row.readings)) refuse('a case is not neutral raw evidence')
  }
  if (new Set(raw.map(row => row.case)).size !== raw.length) refuse('two cases have one name')

  if (raw.length > input.cut.length) refuse('it has more cases than the evidence cut')

  const omits: string[] = []
  const stated = raw.every(row => row.status !== undefined)
  // Equal evidence, whatever its order: with each outcome where the packet states one, else the readings alone.
  const outcome = (row: { status?: string; readings: unknown }): object => ({ succeeded: row.status === 'succeeded', readings: row.readings })
  if (stated && raw.length === input.cut.length) {
    if (multiset(raw.map(outcome)) !== multiset(input.cut.map(outcome))) refuse('its outcomes or readings are not those of the evidence cut')
  } else {
    const withReadings = raw.filter(row => row.readings.length > 0)
    if (multiset(withReadings.map(row => row.readings)) !== multiset(ranked(input.cut).map(item => item.readings))) {
      refuse('its readings are not those of the evidence cut')
    }
    if (input.cut.some(item => item.readings.length === 0)) omits.push(UNSUCCESSFUL)
  }
  const given = (value: unknown): boolean => isRecord(value) && Object.keys(value).length > 0
  if (input.cut.length > 0 && !raw.every(row => given(row.prescription))) omits.unshift(PRESCRIPTIONS)
  if (input.cut.length > 0 && !raw.every(row => given(row.conditions))) omits.push(CONDITIONS)
  if (!mission) return omits

  const { brief: _brief, ...rest } = initial
  const statements = [input.rules!, input.explanations!].map(text => text.trim()).filter(text => text.length > 16)
  const words = names.filter(name => name.length > 3).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const identity = new RegExp(`(?<![\\w-])(?:job-\\d+${words.map(word => `|${word}`).join('')})(?![\\w-])`)
  for (const { key, text } of texts(rest)) {
    if (key !== undefined && TELLING.test(key)) refuse(`its first view has a field ${key}`)
    if (text === undefined) continue
    if (identity.test(text) || ABSOLUTE_PATH.test(text)) refuse('its first view names a member, a job or a path')
    if (statements.some(statement => text.includes(statement))) refuse('its first view holds the team\'s rules or explanations')
  }

  if (!isRecord(disclosure)) return refuse('its disclosure is not an object')
  if (!only(disclosure, ['initial_sha256', 'rules', 'rank', 'explanations', 'spent_us'])) refuse('its disclosure has an unexpected field')
  if (typeof disclosure.initial_sha256 !== 'string' || !DIGEST.test(disclosure.initial_sha256)
      || disclosure.initial_sha256 !== canonicalDigest(initial)) refuse('its disclosure belongs to another first view')
  if (disclosure.rules !== input.rules || disclosure.explanations !== input.explanations) refuse('its disclosure changes the rules or explanations')
  const readingsOf = new Map(raw.map(row => [row.case, row.readings]))
  const order = Array.isArray(disclosure.rank) ? disclosure.rank.map((name: string) => readingsOf.get(name)) : []
  const wanted = input.rank!.map(event => input.cut.find(item => item.event === event)!.readings)
  if (new Set(disclosure.rank as string[]).size !== order.length || canonicalDigest(order) !== canonicalDigest(wanted)) refuse('its disclosure changes the ranking')
  return omits
}
