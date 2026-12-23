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
export const RESULTS = 'numerical results'
export const LIMITS = 'public limits'
/** This runtime sees receipts, not design files, so its own packets always lack these two. */
export const RUNTIME_OMITS: readonly string[] = Object.freeze([PRESCRIPTIONS, CONDITIONS])
/** With no settled job, as always when nobody meters the work, there is no result to judge either. */
export const runtimeOmits = (cut: readonly Evidence[]): readonly string[] => cut.length === 0 ? [RESULTS, ...RUNTIME_OMITS] : RUNTIME_OMITS

/** Why no reviewer may read a packet. */
export class PacketError extends Error {}

/** The packets this runtime builds from its receipts. */
export function buildPackets(input: Material): Packets {
  const { capacity, budget_us, wall_limit_us, physical_cores } = input.manifest
  // Aliases follow the readings and then the rest of the content, so no order, name or job number reaches the first view.
  const cases = input.cut.map(({ event, kind, status, verified, readings }) => ({ event, row: { kind, status, verified, readings } }))
    .map(item => ({ ...item, key: canonicalDigest(item.row.readings) + canonicalDigest(item.row) })).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  const alias = new Map(cases.map((item, i) => [item.event, `case-${i}`]))
  const initial = {
    brief: input.brief, constraints: { capacity, budget_us, wall_limit_us, physical_cores },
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
const TELLING = /^(?:rules?|rank(?:ing|ed)?|explanations?|(?:technical_)?history|spent(?:_us)?|instance|actor|author|session|job)$/i
const ABSOLUTE_PATH = /(?:^|[^\w])\/+[^\s/"']+\/[^\s"']|(?:^|[^A-Za-z])[A-Za-z]:[\\/]|\\\\\w/

/** Every key and string inside a value. */
function* texts(value: unknown): Generator<{ key?: string; text?: string }> {
  if (typeof value === 'string') yield { text: value }
  else if (Array.isArray(value)) for (const item of value) yield* texts(item)
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) { yield { key }; yield* texts(item) }
}

/**
 * Check a provider's packet against the run's own record, and say what it leaves out.
 * @param names - identifiers of the run, its members and its posts, which a blind first view must not name.
 * @returns the omissions. Throws a {@link PacketError} that says why no reviewer may read the packet.
 */
export function checkPackets(packets: Packets, input: Material, names: readonly string[]): string[] {
  const refuse = (why: string): never => { throw new PacketError(why) }
  const mission = input.kind === 'mission'
  const { initial, disclosure } = packets
  if (mission !== (disclosure !== undefined)) refuse('it has the wrong stages')
  if (!isRecord(initial)) return refuse('its first view is not an object')
  if (!only(initial, ['brief', 'constraints', 'raw', 'not_included', ...(mission ? [] : ['technical_history'])])) refuse('its first view has an unexpected field')
  if (typeof initial.brief !== 'string' || initial.brief.trim() !== input.brief.trim()) refuse('it does not hold the original brief')
  if (isRecord(initial.constraints)) {
    for (const key of ['capacity', 'budget_us', 'wall_limit_us', 'physical_cores'] as const) {
      if (Object.hasOwn(initial.constraints, key) && initial.constraints[key] !== input.manifest[key]) refuse(`its limit ${key} is not the one of this run`)
    }
  }
  if (!Array.isArray(initial.raw)) return refuse('it has no raw evidence')
  const raw = initial.raw as unknown as ReviewCase[]
  // Every stated field has to agree with one settled job, so a case cannot say anything the run did not record.
  const stated = (['kind', 'status', 'verified'] as const).filter(key => raw.some(row => isRecord(row) && row[key] !== undefined))
  const project = (row: Partial<ReviewCase>): string => canonicalDigest([row.readings, ...stated.map(key => row[key] ?? null)])
  const left = [...input.cut]
  let before = ''
  for (const [i, row] of raw.entries()) {
    if (!isRecord(row) || !only(row, ['case', 'kind', 'status', 'verified', 'readings', 'prescription', 'conditions'])
        || !validReadings(row.readings)) return refuse('a case is not neutral raw evidence')
    const place = canonicalDigest(row.readings)
    if (row.case !== `case-${i}` || place < before) refuse('its cases are not in the neutral order')
    before = place
    const match = left.findIndex(item => project(item) === project(row))
    if (match < 0) refuse('a case is not one of the evidence cut')
    left.splice(match, 1)
  }
  if (ranked(left).length > 0) refuse('it leaves out readings of the evidence cut')
  if (!mission && canonicalDigest(initial.technical_history) !== canonicalDigest(input.history)) refuse('it does not hold the technical history of the cut')

  const omits: string[] = []
  /** Whether a value says anything at all, at any depth. */
  const says = (value: unknown): boolean => typeof value === 'string' ? value.trim() !== ''
    : value !== null && typeof value === 'object' ? Object.values(value).some(says) : value !== null && value !== undefined
  const given = (value: unknown): boolean => isRecord(value) && says(value)
  if (!says(initial.constraints)) omits.push(LIMITS)
  if (raw.length === 0) omits.push(RESULTS)
  if (raw.length === 0 || !raw.every(row => given(row.prescription))) omits.push(PRESCRIPTIONS)
  if (left.length > 0 || (!stated.includes('status') && input.cut.some(item => item.readings.length === 0))) omits.push(UNSUCCESSFUL)
  if (raw.length === 0 || !raw.every(row => given(row.conditions))) omits.push(CONDITIONS)
  if (initial.not_included !== undefined && (!Array.isArray(initial.not_included)
      || canonicalDigest([...initial.not_included].sort()) !== canonicalDigest([...omits].sort()))) refuse('its not_included is not what it leaves out')
  if (!mission) return omits

  // The brief and the case names are as they should be. No other text may point at a case.
  const rest = { constraints: initial.constraints, raw: raw.map(({ case: _name, ...row }) => row) }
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
  const readingsOf = new Map(raw.map(row => [row.case, row.readings]))
  const order = Array.isArray(disclosure.rank) ? disclosure.rank.map((name: string) => readingsOf.get(name)) : []
  const wanted = input.rank!.map(event => input.cut.find(item => item.event === event)!.readings)
  if (new Set(disclosure.rank as string[]).size !== order.length || canonicalDigest(order) !== canonicalDigest(wanted)) refuse('its disclosure changes the ranking')
  return omits
}
