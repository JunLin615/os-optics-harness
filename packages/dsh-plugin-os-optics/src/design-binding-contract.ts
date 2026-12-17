/**
 * The design binding shared by the plugin Host (`design-binding.ts`, the team observer, the run publisher) and the
 * workbench (`client/`). Browser-safe: no Node or DOM API here.
 *
 * A design is the user's optical design: a stable id the runtime registers, a title and a short spec, its own design
 * tree and team store in the workspace (`<workspace>/.os-optics/designs/<id>/`, the Kit's `design_scope.py`), and
 * optionally the design it was derived from. A conversation is an entry point: the runtime binds each conversation's
 * lead (its root Session) to at most one design, and every helper of that lead writes the same design (or a variant,
 * a working copy on its own branch of the design's tree, that the lead or the user assigned). Browsing, comparing and
 * previewing never change a binding.
 *
 * The binding reaches every command an agent runs through the shell environment (`BINDING_ENV`, read by the Kit, the
 * workspace scripts and the Engine-run publisher) and every host-run Kit call through `hostCallEnv`.
 *
 * Route: one exact path on the runtime's authenticated `/api` channel, POST only, JSON body `DesignBindingRequest`.
 */

export const DESIGN_BINDING_PATH = '/api/os-optics.design-binding'
/** Browser-relative form of {@link DESIGN_BINDING_PATH}. */
export const DESIGN_BINDING_ROUTE = DESIGN_BINDING_PATH.slice(1)
export const DESIGN_BINDING_SCHEMA = 'os-optics.design-binding'
/** The registration file of a design: `<workspace>/.os-optics/designs/<id>/design.json`. */
export const DESIGN_SCHEMA = 'os-optics.design'
export const DESIGN_STORE_DIR = '.os-optics'
export const DESIGNS_DIR = 'designs'
export const DESIGN_FILE = 'design.json'
/** A design id and a variant name: the Kit tree's branch grammar. */
export const DESIGN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/
/** The model tool through which an agent proposes its design intent (the runtime validates and records it). */
export const DESIGN_TOOL = 'design'
/** A runtime-registered design id: `d-` and 12 lowercase hex digits (inside {@link DESIGN_ID_PATTERN}). */
export const REGISTERED_ID_PATTERN = /^d-[0-9a-f]{12}$/
/** A design tree node id (the Kit's grammar for `DSH_OSO_DESIGN_BASE` and the node of a source). */
export const NODE_ID_PATTERN = /^[0-9a-f]{6,64}$/
/** The `id` of the one `historical` row of a list (the workspace's unscoped records), and the `source` word for them. */
export const LEGACY_DESIGN = 'legacy'
/** Longest title the runtime keeps (an automatic title, from the first user message, is cut to this). */
export const TITLE_MAX = 60
/** Longest one-line spec the runtime keeps. */
export const SPEC_MAX = 300

/**
 * Working folders. Every working copy (a design's baseline, each of its variants) has its own folder in the workspace,
 * visible to the user: `<workspace>/designs/<folder>/main` (the baseline) and `<workspace>/designs/<folder>/variants/
 * <variant>`. `<folder>` is fixed when the design is registered (`DesignRecord.workdir`, workspace-relative) and never
 * moves; a design registered before working folders existed gets one on its next binding.
 */
export const WORK_ROOT = 'designs'
export const BASELINE_DIR = 'main'
export const VARIANTS_DIR = 'variants'
/** Longest slug part of a design folder name. */
export const FOLDER_SLUG_MAX = 40

/**
 * The folder name of a design (`<slug>-<last 6 hex of the id>`; `design-<6 hex>` when the title has no ASCII letter or
 * digit). Lowercase ASCII letters, digits and `-` only, so it is the same on every platform and in every shell.
 */
export function designFolderName(title: string, id: string): string {
  const slug = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, FOLDER_SLUG_MAX).replace(/-+$/g, '')
  const tail = id.replace(/[^0-9a-z]/g, '').slice(-6)
  return `${slug === '' ? 'design' : slug}-${tail}`
}

/**
 * The workspace-relative POSIX path of a working copy: `<workdir>/main`, or `<workdir>/variants/<variant>`.
 * @param workdir - the design's `DesignRecord.workdir` (`designs/<folder>`).
 */
export function workingCopyRel(workdir: string, variant?: string): string {
  return variant === undefined || variant === '' ? `${workdir}/${BASELINE_DIR}` : `${workdir}/${VARIANTS_DIR}/${variant}`
}

/** The environment of a bound command (all DSH_*: the only names a DSH shell contributor may set). */
export const BINDING_ENV = {
  design: 'DSH_OSO_DESIGN_ID',
  workspace: 'DSH_OSO_DESIGN_WORKSPACE',
  variant: 'DSH_OSO_DESIGN_VARIANT',
  base: 'DSH_OSO_DESIGN_BASE',
  /** `<design>[@<node>]` a derived design was made from: provenance, never a write target. */
  source: 'DSH_OSO_DESIGN_SOURCE',
  /** The absolute working folder of this binding's working copy ({@link workingCopyRel}): the default place of its
   *  project files, runs (`results/`), pending records and deliverable (`deliverable/`). */
  dir: 'DSH_OSO_DESIGN_DIR',
} as const
export type BindingEnvKey = (typeof BINDING_ENV)[keyof typeof BINDING_ENV]

/** Where a design came from. `legacy` = adopted or copied from the workspace's unscoped (pre-binding) records. */
export type DesignSource =
  | { readonly design: string; readonly node?: string }
  | { readonly legacy: true; readonly node?: string }

/** `design.json`, written by the Host only (atomically); everything else reads it. */
export interface DesignRecord {
  readonly schema: typeof DESIGN_SCHEMA
  readonly v: 1
  readonly id: string
  /** What the user calls it ("50 mm F1.4 portrait lens"); shown in the UI. */
  readonly title: string
  /** One line of the authorized requirements ("f = 50 mm, F/1.4, full frame"); may be empty. */
  readonly spec: string
  readonly created_at: string
  readonly updated_at: string
  /** The conversation (root Session) that registered it. */
  readonly created_by: { readonly root: string }
  readonly source: DesignSource | null
  /** The design's folder, workspace-relative POSIX (`designs/<designFolderName>`); absent on a registration written
   *  before working folders existed (the Host adds it on the next binding). */
  readonly workdir?: string
}

/** How a binding came to be: the user in the workbench, the agent's `design` tool, or the runtime before a first
 *  design write of an unbound conversation (`auto`, always a new design). */
export type BindingOrigin = 'user' | 'agent' | 'auto' | 'inherited'

/** One Session's binding (a lead's own, or a helper's variant assignment). */
export interface DesignBinding {
  readonly workspace: string
  readonly design: string
  readonly variant?: string
  /** The node a variant started from. */
  readonly base?: string
  readonly origin: BindingOrigin
  readonly bound_at: string
  /** The absolute working folder of this working copy (`BINDING_ENV.dir`); absent only on a binding read from a file
   *  written before working folders existed (the Host fills it before the binding is used). */
  readonly dir?: string
}

/** Metadata the UI and the agent may see about a design (never its chats, judgments or files). */
export interface DesignSummary {
  readonly id: string
  readonly title: string
  readonly spec: string
  /** `active` = some conversation is bound to it now and running; `idle` otherwise; `delivered` when its own
   *  outcome says DELIVERED; `historical` = the workspace's unscoped (legacy) records, read-only. */
  readonly status: 'active' | 'idle' | 'delivered' | 'historical'
  readonly updated_at: string
  readonly source: DesignSource | null
}

export type DesignBindingAction = 'status' | 'list' | 'new' | 'continue' | 'variant' | 'derive'
export const DESIGN_BINDING_ACTIONS: readonly DesignBindingAction[] = Object.freeze(['status', 'list', 'new', 'continue',
  'variant', 'derive'])

export interface DesignBindingRequest {
  readonly action: DesignBindingAction
  /** The conversation (its lead's Session id). */
  readonly rootSessionId: string
  /** `continue` / `derive` (source) / `variant` (of the bound design when absent). */
  readonly design?: string
  /** `new` / `derive`. */
  readonly title?: string
  readonly spec?: string
  /** `variant`: the working copy's name (a branch name); the Host picks one when absent. */
  readonly variant?: string
  /** `variant`: the node it starts from (the design's HEAD node when absent); `derive`: the source's node. */
  readonly base?: string
}

export interface DesignBindingAnswer {
  readonly schema: typeof DESIGN_BINDING_SCHEMA
  readonly v: 1
  readonly kind: DesignBindingAction
  readonly rootSessionId: string
  /** The conversation's binding after the action; absent = unbound. */
  readonly binding?: DesignBinding
  /** The bound design's summary. */
  readonly design?: DesignSummary
  /** `list`: every design of the conversation's workspace, most recently changed first (plus one `historical` row
   *  when the workspace has unscoped records). */
  readonly designs?: readonly DesignSummary[]
}

/**
 * A refusal. `DESIGN_BUSY`: the conversation is inside a turn (a binding never changes under running work);
 * `DESIGN_NOT_FOUND`; `DESIGN_AMBIGUOUS` (`candidates` lists recognizable titles); `DESIGN_INVALID` (bad id, title or
 * workspace); `NOT_A_CONVERSATION` (not a lead Session); `UNAVAILABLE`.
 */
export interface DesignBindingError {
  readonly schema: typeof DESIGN_BINDING_SCHEMA
  readonly v: 1
  readonly error: { readonly code: DesignBindingErrorCode | string; readonly message: string }
  readonly candidates?: readonly DesignSummary[]
}

export type DesignBindingErrorCode = 'DESIGN_BUSY' | 'DESIGN_NOT_FOUND' | 'DESIGN_AMBIGUOUS' | 'DESIGN_INVALID'
  | 'NOT_A_CONVERSATION' | 'UNAVAILABLE'

/**
 * Tool-gate refusals (`tools/pre-execute`). `DESIGN_SCOPE`: a bound Session's shell call whose explicit `workdir` is
 * outside the binding's working folder, or a file write outside it (a call without a workdir and relative paths run in
 * the folder). `DESIGN_TAKEN_OVER`: another conversation bound the same working copy later (an explicit `continue`);
 * this one writes again only after its own explicit `continue`. `DESIGN_UNAVAILABLE`: the working folder a write needs
 * could not be registered, made or prepared (a file in the way, an unwritable store); nothing ran.
 */
export type DesignGateCode = 'DESIGN_SCOPE' | 'DESIGN_TAKEN_OVER' | 'DESIGN_UNAVAILABLE'

/**
 * The shell environment of a binding: the five {@link BINDING_ENV} names, only those with a value (a contributor leaves
 * the others out, and the runtime discards any ambient `DSH_*` value, so an unbound call carries none of them).
 * `source` is set for a design derived from another registered design (`<id>[@<node>]`); a design adopted from the
 * workspace's unscoped records has no source design to name, so it carries none.
 * @param binding - the binding, or undefined (unbound).
 * @param source - the bound design's registration `source`, when known.
 */
export function bindingEnv(binding: DesignBinding | undefined, source?: DesignSource | null):
  Partial<Record<BindingEnvKey, string>> {
  if (binding === undefined) return {}
  const out: Partial<Record<BindingEnvKey, string>> = {
    [BINDING_ENV.design]: binding.design, [BINDING_ENV.workspace]: binding.workspace,
  }
  if (binding.variant !== undefined && binding.variant !== '') out[BINDING_ENV.variant] = binding.variant
  if (binding.base !== undefined && binding.base !== '') out[BINDING_ENV.base] = binding.base
  if (binding.dir !== undefined && binding.dir !== '') out[BINDING_ENV.dir] = binding.dir
  if (source !== undefined && source !== null && 'design' in source) {
    out[BINDING_ENV.source] = source.node === undefined ? source.design : `${source.design}@${source.node}`
  }
  return out
}

const text = (value: unknown): value is string => typeof value === 'string'

/**
 * A route body, checked: the action, a non-empty `rootSessionId`, and only string optional fields.
 * @returns the request, or undefined when malformed.
 */
export function parseDesignBindingRequest(body: unknown): DesignBindingRequest | undefined {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  const action = record.action
  if (!DESIGN_BINDING_ACTIONS.includes(action as DesignBindingAction)) return undefined
  if (!text(record.rootSessionId) || record.rootSessionId === '' || record.rootSessionId.length > 200) return undefined
  const out: Record<string, unknown> = { action, rootSessionId: record.rootSessionId }
  for (const key of ['design', 'title', 'spec', 'variant', 'base'] as const) {
    const value = record[key]
    if (value === undefined || value === null) continue
    if (!text(value) || value.length > 2000) return undefined
    out[key] = value
  }
  return out as unknown as DesignBindingRequest
}
