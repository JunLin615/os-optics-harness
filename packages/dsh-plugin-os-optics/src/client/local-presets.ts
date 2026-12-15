/**
 * On-device and LAN model servers the Start view walks a user through: one
 * preset per documented example route (`dsh/examples/providers/<kind>.patch.yml`,
 * described in `docs/model-access.md`). The values are not written here: the
 * build reads those example files and derives the presets with
 * `presetFromPatch`, so the guidance cannot drift from the documented route.
 */

/** Local server kinds, in the order the Start view offers them (each names its example file). */
export const LOCAL_KINDS = ['ollama', 'vllm', 'sglang'] as const
export type LocalKind = typeof LOCAL_KINDS[number]

/** What the user types into Settings -> Models -> Add model provider -> Custom model API. */
export interface LocalPreset {
  readonly kind: LocalKind
  /** Provider ID (the example's route id). */
  readonly route: string
  readonly displayName: string
  /** Protocol (the route's `api`). */
  readonly api: string
  /** Endpoint on this computer: the example's scheme, port and path on the loopback address. */
  readonly localBaseURL: string
  readonly port: number
  /** The example's model id. */
  readonly model: string
  readonly contextWindow: number | undefined
  /** Credential reference the example stores the key (or a placeholder) under. */
  readonly keyRef: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/**
 * Derive one preset from a parsed example patch (a YAML list of profile rows).
 * @param kind - the server kind the file documents.
 * @param rows - the parsed patch.
 * @returns the preset.
 * @throws when the example no longer has the shape the guidance relies on (fails the build, not the user).
 */
export function presetFromPatch(kind: LocalKind, rows: unknown): LocalPreset {
  if (!Array.isArray(rows)) throw new Error(`${kind}: the example patch is not a list of rows`)
  const piAi = rows.map(record).find(r => r?.id === 'llm-pi-ai')
  const providers = record(record(piAi?.config)?.providers)
  const entries = providers === undefined ? [] : Object.entries(providers)
  if (entries.length !== 1) throw new Error(`${kind}: expected exactly one llm-pi-ai route, found ${entries.length}`)
  const [route, raw] = entries[0]!
  const profile = record(raw)
  const baseURL = profile?.baseURL
  const api = profile?.api
  const keyRef = profile?.apiKeyEnv
  const models = Array.isArray(profile?.models) ? profile.models.map(record) : []
  const model = models[0]?.id
  if (typeof baseURL !== 'string' || typeof api !== 'string' || typeof keyRef !== 'string' || typeof model !== 'string') {
    throw new Error(`${kind}: route ${route} lacks baseURL, api, apiKeyEnv or a model id`)
  }
  const url = new URL(baseURL)
  const port = Number(url.port)
  if (!Number.isInteger(port) || port <= 0) throw new Error(`${kind}: ${baseURL} names no explicit port`)
  const local = new URL(url.href)
  local.hostname = '127.0.0.1'
  const contextWindow = models[0]?.contextWindow
  return {
    kind,
    route,
    displayName: typeof profile?.displayName === 'string' ? profile.displayName : route,
    api,
    localBaseURL: local.href.replace(/\/$/, ''),
    port,
    model,
    contextWindow: typeof contextWindow === 'number' ? contextWindow : undefined,
    keyRef,
  }
}

/**
 * How the Models page names each protocol id the presets use in its API protocol select (the same in English
 * and Chinese there). Checked against the installed page by the unit tests.
 */
export const PROTOCOL_LABELS: Readonly<Record<string, string>> = {
  'openai-completions': 'OpenAI Chat Completions',
}

/** Presets stamped by the build (scripts/build.mjs); empty in an unbuilt module (unit tests import the derivation). */
declare const __OS_OPTICS_LOCAL_PRESETS__: readonly LocalPreset[] | undefined

/** The presets the Start view shows. */
export function localPresets(): readonly LocalPreset[] {
  return typeof __OS_OPTICS_LOCAL_PRESETS__ === 'undefined' ? [] : __OS_OPTICS_LOCAL_PRESETS__
}
