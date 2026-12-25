/**
 * The requirement binding shared by the plugin Host (`design-binding.ts`, the team observer, the run publisher) and the
 * workbench (`client/`). Browser-safe: no Node or DOM API here.
 *
 * Vocabulary (the requirement-tree round, D1): a **requirement** (需求) is what is to be designed: a stable id the
 * runtime registers, a short name and the full statement, its own design tree and team store in the workspace
 * (`<workspace>/.os-optics/designs/<id>/`, the Kit's `design_scope.py`), and optionally the requirement it was derived
 * from. A **solution** (方案) is a named line of development answering it: a branch of the requirement's tree with its
 * own working folder. A **node** (节点) is one recorded state of a solution. "Design" stays the word for the optical
 * design in a node or a file, and for the design tree. Storage, ids, environment names, schema names and protocol
 * values keep their earlier names (`designs/`, `design.json`, `d-...`, `DSH_OSO_DESIGN_*`, `os-optics.design`, the
 * fields `design` and `variant`, the codes `DESIGN_*`): only what people and the assistant read was renamed.
 *
 * A conversation is an entry point: the runtime binds each conversation's lead (its root Session) to at most one
 * requirement and one solution at a time, and every helper of that lead writes the same solution (or a solution of its
 * own that it started). Browsing, comparing and previewing never change a binding.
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
/** A requirement id and a solution name: the Kit tree's branch grammar. */
export const DESIGN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/
/** The model tool through which an agent names the requirement and solution it works on (the runtime validates and
 *  records it). */
export const REQUIREMENT_TOOL = 'requirement'
/** A runtime-registered design id: `d-` and 12 lowercase hex digits (inside {@link DESIGN_ID_PATTERN}). */
export const REGISTERED_ID_PATTERN = /^d-[0-9a-f]{12}$/
/** A design tree node id (the Kit's grammar for `DSH_OSO_DESIGN_BASE` and the node of a source). */
export const NODE_ID_PATTERN = /^[0-9a-f]{6,64}$/
/** The `id` of the one `historical` row of a list (the workspace's unscoped records), and the `source` word for them. */
export const LEGACY_DESIGN = 'legacy'
/** Longest name the runtime keeps (`name`, mirrored in `title`; a fallback name, from the first user message, is cut
 *  to this). */
export const TITLE_MAX = 60
export const NAME_MAX = TITLE_MAX
/** Longest one-line summary of the statement the runtime keeps (`spec`, for earlier readers). */
export const SPEC_MAX = 300
/** Longest requirement statement (`requirement`). */
export const STATEMENT_MAX = 4000
/** Most earlier statements a registration keeps (`revisions`, oldest first). */
export const REVISIONS_MAX = 20
/** The first solution of a new requirement when nobody names it. */
export const FIRST_SOLUTION = 's1'
/**
 * The choice of a requirement is the lead's: in a workspace that has requirements, a conversation that has not chosen
 * runs its commands read-only, and its writes are refused (a file tool's) or blocked (a command's) until its lead
 * chooses. The last resort, when the lead itself was refused in this many separate model steps and writes again without
 * choosing: the runtime starts a new requirement for the conversation
 * (never touching an existing one) and says so. Only where nobody can be asked: Autonomous mode, and a mode that
 * cannot be read (after more steps). In User-Directed mode a person is present, so the runtime never starts a
 * requirement on its own: the lead keeps being told to ask one short question and end its turn, and the person can
 * choose in the workbench (`CHOICE_REFUSALS_NEVER`). Counted per conversation, across app restarts.
 */
export const CHOICE_REFUSALS_AUTONOMOUS = 3
/** The refused steps before the last resort when the design mode cannot be read. */
export const CHOICE_REFUSALS_UNKNOWN_MODE = 6
/** `RequirementChoice.limit` where the runtime never starts a requirement on its own (User-Directed mode). */
export const CHOICE_REFUSALS_NEVER = 0

/**
 * Working folders. Every solution of a requirement has its own folder in the workspace, visible to the user:
 * `<workspace>/designs/<folder>/<solution>`. `<folder>` is fixed when the requirement is registered
 * (`DesignRecord.workdir`, workspace-relative) and never moves; a requirement registered before working folders existed
 * gets one on its next binding. Folders made before solutions keep working where they are: the baseline
 * `<folder>/main` (the solution `main`, also of a binding that names no solution) and `<folder>/variants/<name>`
 * (the solution `<name>`, as long as that folder exists).
 */
export const WORK_ROOT = 'designs'
export const BASELINE_DIR = 'main'
export const VARIANTS_DIR = 'variants'
/** Names no solution may take: they are folders of the earlier layout. */
export const RESERVED_SOLUTIONS: readonly string[] = Object.freeze([VARIANTS_DIR])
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
 * The workspace-relative POSIX path of a working copy in the earlier layout: `<workdir>/main`, or
 * `<workdir>/variants/<variant>`. Folders made before solutions are still found there (the Host checks the disk).
 * @param workdir - the requirement's `DesignRecord.workdir` (`designs/<folder>`).
 */
export function workingCopyRel(workdir: string, variant?: string): string {
  return variant === undefined || variant === '' ? `${workdir}/${BASELINE_DIR}` : `${workdir}/${VARIANTS_DIR}/${variant}`
}

/**
 * The workspace-relative POSIX path of a solution's working folder: `<workdir>/<solution>` (no solution named: the
 * baseline `<workdir>/main`).
 */
export function solutionRel(workdir: string, solution?: string): string {
  return `${workdir}/${solution === undefined || solution === '' ? BASELINE_DIR : solution}`
}

/** The solution a binding names: its `variant`, else the baseline `main` (a binding made before solutions). */
export function solutionOf(binding: { readonly variant?: string | undefined }): string {
  return binding.variant === undefined || binding.variant === '' ? BASELINE_DIR : binding.variant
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

/** Who wrote a statement: the person (their message, or their entry in the workbench) or the assistant. Absent: unknown. */
export type StatementAuthor = 'user' | 'assistant'
/** One earlier statement of a requirement, replaced at `at`. `by`: who replaced it, so the author of the next statement. */
export interface RequirementRevision { readonly at: string; readonly requirement: string; readonly by?: StatementAuthor }
/** The first statement of a requirement and who wrote it. It is never changed or dropped. */
export interface RequirementOriginal { readonly requirement: string; readonly by?: StatementAuthor }

/**
 * `design.json`: the registration of a requirement. The Host writes it for a bound conversation (atomically); the Kit
 * writes it only outside a host (no `workdir`, `created_by.root` the session or `"kit"`). Everything else reads it.
 */
export interface DesignRecord {
  readonly schema: typeof DESIGN_SCHEMA
  readonly v: 1
  readonly id: string
  /** The requirement's name for earlier readers: always equal to `name` when that is written. */
  readonly title: string
  /** The statement cut to one line of at most `SPEC_MAX` characters, for earlier readers; may be empty. */
  readonly spec: string
  /** The short name ("50 mm F1.4 portrait lens"), written by the assistant, editable; absent on earlier records
   *  (readers use `title`). */
  readonly name?: string
  /** The full statement of what is to be designed (at most `STATEMENT_MAX`); absent on earlier records (readers use
   *  `spec`). */
  readonly requirement?: string
  /** Earlier statements, oldest first, at most `REVISIONS_MAX`. */
  readonly revisions?: readonly RequirementRevision[]
  /** The first statement; absent when an earlier record no longer shows it. */
  readonly original?: RequirementOriginal
  readonly created_at: string
  readonly updated_at: string
  /** The conversation (root Session) that registered it (`"kit"`: the Kit, outside a host). */
  readonly created_by: { readonly root: string }
  readonly source: DesignSource | null
  /** The design's folder, workspace-relative POSIX (`designs/<designFolderName>`); absent on a registration written
   *  before working folders existed (the Host adds it on the next binding). */
  readonly workdir?: string
}

/** How a binding came to be: the user in the workbench, the agent's `requirement` tool, or the runtime before a first
 *  write of an unbound conversation (`auto`, always a new requirement). */
export type BindingOrigin = 'user' | 'agent' | 'auto' | 'inherited'

/** One Session's binding (a lead's own, or a helper's own solution). */
export interface DesignBinding {
  readonly workspace: string
  /** The requirement's id. */
  readonly design: string
  /** The solution (a branch of the requirement's tree). Set on every binding made since solutions; absent on an
   *  earlier baseline binding, which is the solution `main` ({@link solutionOf}; its commands carry
   *  `DSH_OSO_DESIGN_VARIANT=main`). */
  readonly variant?: string
  /** The node a solution started from. */
  readonly base?: string
  readonly origin: BindingOrigin
  readonly bound_at: string
  /** The absolute working folder of this working copy (`BINDING_ENV.dir`); absent only on a binding read from a file
   *  written before working folders existed (the Host fills it before the binding is used). */
  readonly dir?: string
}

/** Metadata the UI and the agent may see about a requirement (never its chats, judgments or files). */
export interface DesignSummary {
  readonly id: string
  /** The requirement's name. */
  readonly title: string
  /** The statement's one-line summary (at most `SPEC_MAX`). */
  readonly spec: string
  /** The full statement, on the answers about one requirement (absent in lists). */
  readonly statement?: string
  /** `active` = some conversation is bound to it now and running; `idle` otherwise; `delivered` when its own
   *  outcome says DELIVERED; `historical` = the workspace's unscoped (legacy) records, read-only. */
  readonly status: 'active' | 'idle' | 'delivered' | 'historical'
  readonly updated_at: string
  readonly source: DesignSource | null
}

/** `variant` is the earlier name of `solution` (a new solution that starts from the bound solution's newest node). */
export type DesignBindingAction = 'status' | 'list' | 'new' | 'continue' | 'solution' | 'variant' | 'derive' | 'rename'
export const DESIGN_BINDING_ACTIONS: readonly DesignBindingAction[] = Object.freeze(['status', 'list', 'new', 'continue',
  'solution', 'variant', 'derive', 'rename'])

export interface DesignBindingRequest {
  readonly action: DesignBindingAction
  /** The conversation (its lead's Session id). */
  readonly rootSessionId: string
  /** `continue` / `rename` (the bound requirement when absent) / `derive` (source): a requirement id. */
  readonly design?: string
  /** `new` / `derive` / `rename`: the requirement's name (`title` is its earlier spelling). `new` without a name is
   *  taken only from the person answering a pending choice ("Start a new requirement"): the name and the statement
   *  then come from the conversation's first message, for the lead to correct. */
  readonly name?: string
  readonly title?: string
  /** `new` / `derive` / `rename`: the statement (`spec` is its earlier spelling). */
  readonly statement?: string
  readonly spec?: string
  /** `solution`: the solution's name (the Host picks one when absent); `new` / `continue`: the solution to work on. */
  readonly solution?: string
  /** `variant`: the new solution's name (the Host picks one when absent). */
  readonly variant?: string
  /** `solution`: where it starts: a node id, `current` (the bound solution's newest node) or `requirement`. */
  readonly from?: string
  /** `variant`: the node it starts from (the bound solution's newest node when absent); `derive`: the source's node. */
  readonly base?: string
  /** The workbench's language (`zh`, `en`, ...): the Host writes the chat's switch marker in it. */
  readonly locale?: string
}

export interface DesignBindingAnswer {
  readonly schema: typeof DESIGN_BINDING_SCHEMA
  readonly v: 1
  readonly kind: DesignBindingAction
  readonly rootSessionId: string
  /** The conversation's binding after the action; absent = unbound. */
  readonly binding?: DesignBinding
  /** The bound requirement's summary. */
  readonly design?: DesignSummary
  /** The bound requirement is not in its workspace: the project folder is gone, or another one is in its place. */
  readonly lost?: true
  /** `list`: every requirement of the conversation's workspace, most recently changed first (plus one `historical`
   *  row when the workspace has unscoped records). */
  readonly designs?: readonly DesignSummary[]
  /** The conversation has no requirement and its agents were refused a write until its lead chooses one
   *  ({@link RequirementChoice}); absent otherwise. The workbench then offers the choice to the person. */
  readonly choice?: RequirementChoice
}

/** A choice of requirement that is pending for a conversation. */
export interface RequirementChoice {
  /** The separate steps of the lead that were refused so far (0: only a helper was refused). */
  readonly refusals: number
  /** The refusals after which the runtime starts a new requirement itself (`CHOICE_REFUSALS_*`); 0
   *  (`CHOICE_REFUSALS_NEVER`): never, the person settles it (User-Directed mode). */
  readonly limit: number
}

/**
 * A refusal. `DESIGN_BUSY`: the conversation is inside a turn (a binding never changes under running work);
 * `CHOICE_SETTLED`: the request was made for a conversation without a requirement, which got one meanwhile (the
 * runtime's last resort, the lead's own choice): that one stands and nothing else was changed or left behind;
 * `DESIGN_NOT_FOUND`; `DESIGN_AMBIGUOUS` (`candidates` lists recognizable names); `DESIGN_INVALID` (bad id, name,
 * solution or workspace); `NOT_A_CONVERSATION` (not a lead Session); `UNAVAILABLE`. The codes are protocol values and
 * keep their names.
 */
export interface DesignBindingError {
  readonly schema: typeof DESIGN_BINDING_SCHEMA
  readonly v: 1
  readonly error: { readonly code: DesignBindingErrorCode | string; readonly message: string }
  readonly candidates?: readonly DesignSummary[]
  /** `CHOICE_SETTLED` and `DESIGN_BUSY`: what the conversation is bound to now, for a page that has not seen it yet. */
  readonly binding?: DesignBinding
  readonly design?: DesignSummary
  readonly lost?: true
}

export type DesignBindingErrorCode = 'DESIGN_BUSY' | 'CHOICE_SETTLED' | 'DESIGN_NOT_FOUND' | 'DESIGN_AMBIGUOUS' | 'DESIGN_INVALID'
  | 'NOT_A_CONVERSATION' | 'UNAVAILABLE'

/**
 * Tool-gate refusals (`tools/pre-execute`). `DESIGN_SCOPE`: a bound Session's shell call whose explicit `workdir` is
 * outside the binding's working folder, or a file write outside it (a call without a workdir and relative paths run in
 * the folder); also, after the call, a file write outside the workspace that the read-only sandbox of an unbound
 * conversation refused (choosing would not let it run, so it counts for nothing). `DESIGN_TAKEN_OVER`: another conversation bound the same solution later (an explicit `continue` or
 * `solution`); this one writes again only after its own explicit `continue` or `solution`. `DESIGN_UNAVAILABLE`: the
 * working folder a write needs could not be registered, made or prepared (a file in the way, an unwritable store);
 * nothing ran. `REQUIREMENT_CHOICE`: a file tool's write (or a call that asks for sandbox escalation) of an unbound
 * conversation in a workspace that already has requirements, refused until the conversation's lead chooses: the lead with
 * the list and the two answers (continue one, or a new one), a helper with the instruction to tell its lead. (Its shell
 * commands run read-only meanwhile; a write the sandbox blocked carries the same choice in its result.)
 */
export type DesignGateCode = 'DESIGN_SCOPE' | 'DESIGN_TAKEN_OVER' | 'DESIGN_UNAVAILABLE' | 'REQUIREMENT_CHOICE'

/**
 * The shell environment of a binding: the {@link BINDING_ENV} names, only those with a value (a contributor leaves
 * the others out, and the runtime discards any ambient `DSH_*` value, so an unbound call carries none of them).
 * `DSH_OSO_DESIGN_VARIANT` is always the solution the Host shows for the binding ({@link solutionOf}): a binding stored
 * before solutions carries `main`, so the Kit writes the branch the Host names (the stored binding and its folder are
 * not rewritten). `source` is set for a design derived from another registered design (`<id>[@<node>]`); a design
 * adopted from the workspace's unscoped records has no source design to name, so it carries none.
 * @param binding - the binding, or undefined (unbound).
 * @param source - the bound design's registration `source`, when known.
 */
export function bindingEnv(binding: DesignBinding | undefined, source?: DesignSource | null):
  Partial<Record<BindingEnvKey, string>> {
  if (binding === undefined) return {}
  const out: Partial<Record<BindingEnvKey, string>> = {
    [BINDING_ENV.design]: binding.design, [BINDING_ENV.workspace]: binding.workspace,
    [BINDING_ENV.variant]: solutionOf(binding),
  }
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
  for (const key of ['design', 'name', 'title', 'statement', 'spec', 'solution', 'variant', 'from', 'base', 'locale'] as const) {
    const value = record[key]
    if (value === undefined || value === null) continue
    if (!text(value) || value.length > (key === 'statement' ? 2 * STATEMENT_MAX : 2000)) return undefined
    out[key] = value
  }
  return out as unknown as DesignBindingRequest
}
