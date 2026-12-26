/**
 * The Live page's "Recompute in the app" (os-optics-kit#250, os-optics-kit `docs/en/viewer-embedding.md`
 * "Recomputing"), shared by the plugin Host (`recompute.ts`) and the workbench client (`client/recompute-client.ts`,
 * `client/viewer-protocol.ts`). No Node or DOM API here.
 *
 * The Viewer starts no run. A workbench whose challenge lists `actions: ["recompute"]` gets `os-optics.recompute`
 * from the Live page when the user presses the button; the workbench checks it, asks the user, and runs the bundled
 * Kit with the request's `argv` (always `live run ...`) as an argument list, never through a shell, in the workspace
 * the Viewer serves. Everything in the request comes from the framed page and is untrusted: the argument list is
 * checked here word by word against what `live run` takes (an exact allow-list, no abbreviations, no `--opt=value`),
 * and the Host checks again that every path in it stays inside that workspace before anything runs.
 *
 * The client talks to the Host over one exact route on the runtime's authenticated `/api` channel (owner only):
 * `check` (could this run now; nothing is started), `start` (after the user confirmed) and `status` (poll until the
 * run ends).
 */

/** Browser-relative route on the runtime's authenticated `/api` channel (exact path, owner only). */
export const RECOMPUTE_PATH = '/api/os-optics.recompute'

/** The bridge action a workbench announces in its challenge, and the Live page's capability. */
export const RECOMPUTE_ACTION = 'recompute'
export const RECOMPUTE_CAPABILITY = 'recompute'

/** A request's own id (the Kit's grammar). */
export const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/
/** A refusal code (the Kit's grammar). */
export const REASON = /^[A-Z][A-Z0-9_]{0,63}$/
/** Most words in `argv`, and the longest word (the Kit bridge's own bounds). */
export const RECOMPUTE_ARGV_MAX = 64
export const RECOMPUTE_ARG_MAX = 4096
/** Longest `command` (the one-line form of `argv`, for the log only) and `run_dir`/`attempt`/`case` accepted. */
export const RECOMPUTE_COMMAND_MAX = RECOMPUTE_ARGV_MAX * (RECOMPUTE_ARG_MAX + 3) + 64
export const RECOMPUTE_TEXT_MAX = 300
/** Longest `message` in a status (the Kit shows at most this many characters). */
export const STATUS_MESSAGE_MAX = 300
/** A conversation id the Kit records a run under (`live run --session`). */
export const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

/** The states of `os-optics.recompute.status`. */
export type RecomputeState = 'started' | 'refused' | 'failed' | 'finished'
/** The refusals the Live page names; any other code reads there as a plain refusal. */
export type RecomputeReason = 'WORKSPACE_READ_ONLY' | 'BUSY' | 'DECLINED' | 'KIT_UNAVAILABLE' | 'INVALID_REQUEST'

/** One request the Live page sent, as checked by the protocol (`viewer-protocol.ts`). */
export interface RecomputeRequest {
  readonly requestId: string
  /** `"<case>/<n>"`. */
  readonly attempt: string
  readonly case: string
  /** The arguments of `os-optics-kit`, beginning `live`, `run`. */
  readonly argv: readonly string[]
  /** The same command as one line, for the log and the confirmation only (never run). */
  readonly command: string
  /** The run directory of the new attempt (the `--out-dir` of `argv`). */
  readonly runDir: string
}

/** What the Host answers (`check`, `start`, `status`). */
export interface RecomputeAnswer {
  /** `ok`: `check` found nothing in the way. */
  readonly state: RecomputeState | 'ok'
  readonly reason?: string
  readonly message?: string
  /** `check`: the Engine arguments after `--` (from the attempt's record), for the confirmation. */
  readonly engine_args?: readonly string[]
}

/** The client's request body. */
export interface RecomputeBody {
  readonly op: 'check' | 'start' | 'status'
  readonly request_id: string
  /** `check`, `start`: the folder of the workspace the Viewer serves, as the runtime lists it. */
  readonly workspace_path?: string
  /** `check`, `start`: the conversation the run is recorded under (`OS_OPTICS_KIT_LIVE_SESSION`). */
  readonly session_id?: string
  /** `check`, `start`: the focused Session, whose permission mode says whether the app may write. */
  readonly focused_id?: string
  /** `check`, `start`: the workbench shows every design read-only (the Viewer's `workspace` scope). */
  readonly browsing?: boolean
  readonly argv?: readonly string[]
  readonly run_dir?: string
}

/**
 * Cut a message to what the Live page shows.
 * @param text - any text.
 * @returns at most STATUS_MESSAGE_MAX characters, or undefined for nothing.
 */
export function statusMessage(text: string | undefined): string | undefined {
  if (typeof text !== 'string') return undefined
  const plain = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  if (plain === '') return undefined
  return plain.length <= STATUS_MESSAGE_MAX ? plain : `${plain.slice(0, STATUS_MESSAGE_MAX - 1)}…`
}

/** `live run` options that take a path (checked to stay inside the workspace). */
const PATH_OPTIONS: ReadonlySet<string> = new Set(['--out-dir', '--channel', '--parent-project'])
/** `live run` options that take another value. */
const VALUE_OPTIONS: ReadonlySet<string> = new Set(['--case', '--stream-id', '--case-title', '--project-name', '--version', '--parent',
  '--label', '--agent', '--session'])
/** `live run` options without a value. */
const FLAG_OPTIONS: ReadonlySet<string> = new Set(['--keep-current', '--root'])
/**
 * The Engine's `os-optics project run` options (os-optics `cli.py`), sorted by what a recorded Engine argument may do
 * with them. Every long option of `project run` but `--help` is in exactly one of the three lists, and its one short
 * option besides `-h` is `-o` (`--output`): `test/unit/recompute.test.ts` compares them with the options pinned from
 * the Engine's `main`, and `test/integration/recompute.test.ts` with the installed Engine's own parser (linux-kit).
 * A new Engine option fails those tests until it is placed here.
 */
/** Options the Kit sets itself: an Engine argument must never name them. */
export const RESERVED_ENGINE = Object.freeze(['out-dir', 'progress'] as const)
/** Options that name a file or folder the Engine reads or writes: `-o`/`--output` (written), `--catalog` (read) and
 *  `--pattern-dir` (read). Their values are checked like the other paths. */
export const ENGINE_PATH_OPTIONS = Object.freeze(['output', 'catalog', 'pattern-dir'] as const)
/** The other options: neither a path nor set by the Kit, passed to the Engine as they were recorded. */
export const ENGINE_OTHER_OPTIONS = Object.freeze(['status-contract', 'pupil-rays', 'ray-data', 'max-memory-mib', 'max-artifact-mib',
  'no-preflight', 'model-kind', 'configuration'] as const)

/**
 * Whether a path word holds a `..` segment (also `C:..` and the dot-and-space spellings Windows reads as `..`). Such a
 * word is refused outright: the Host could only resolve it textually, whereas the OS and the Kit (`Path.resolve()`)
 * follow a symbolic link before they apply `..`, so `link/../x` names a place under the link's target.
 * @param path - one path word.
 * @returns true when a segment goes up.
 */
export function goesUp(path: string): boolean {
  return path.split(/[\\/]/).some(segment => /^(?:[A-Za-z]:)?[. ]*\.\.[. ]*$/.test(segment))
}

/** A checked `live run` argument list. */
export interface RunArguments {
  readonly project: string
  readonly outDir: string
  /** Every path the run reads or writes that the list names: the Project, `--out-dir`, `--channel`,
   *  `--parent-project` and the Engine's `-o`/`--output` file, `--catalog` file and `--pattern-dir` folder. */
  readonly paths: readonly string[]
  /** The Engine arguments after `--` (the attempt's record), shown for confirmation. */
  readonly engineArgs: readonly string[]
  /** `--session`, when the list names one (the Host refuses one other than the workbench's own conversation). */
  readonly session?: string
}

/** Why an argument list is refused. */
export interface ArgumentRefusal {
  readonly code: 'INVALID_REQUEST'
  readonly message: string
}

/**
 * Check the argument list of a recomputation word by word: `live`, `run`, one Project, `--out-dir` once, and only the
 * other options `live run` takes, each spelled out exactly (`--opt value`; no abbreviation, no `--opt=value`, no value
 * that looks like an option). After `--` come the Engine's arguments from the attempt's record: none may name
 * `--out-dir` or `--progress` (also abbreviated or with `=`), which the Kit sets itself; an Engine `-o`/`--output` file,
 * `--catalog` file or `--pattern-dir` folder (in every spelling argparse takes: an unambiguous prefix, `=value`) is a
 * path like the others. No path may hold a `..` segment (`goesUp`).
 * @param argv - the request's `argv`.
 * @returns the arguments, or why they are refused.
 */
export function parseRunArguments(argv: unknown): { ok: true; run: RunArguments } | { ok: false; refusal: ArgumentRefusal } {
  const refuse = (message: string): { ok: false; refusal: ArgumentRefusal } => ({ ok: false, refusal: { code: 'INVALID_REQUEST', message } })
  if (!Array.isArray(argv) || argv.length < 3 || argv.length > RECOMPUTE_ARGV_MAX) return refuse('The arguments are not a live run.')
  for (const word of argv) {
    // NUL cannot pass to a program; the rest of the control characters have no place in a path or a name here.
    if (typeof word !== 'string' || word.length === 0 || word.length > RECOMPUTE_ARG_MAX || /[\u0000-\u001f\u007f]/.test(word)) {
      return refuse('An argument is empty, too long or holds a control character.')
    }
  }
  const words = argv as string[]
  if (words[0] !== 'live' || words[1] !== 'run') return refuse('The arguments do not begin with "live run".')
  const cut = words.indexOf('--', 2)
  const kit = cut < 0 ? words.slice(2) : words.slice(2, cut)
  const engineArgs = cut < 0 ? [] : words.slice(cut + 1)
  const paths: string[] = []
  const seen = new Set<string>()
  let project: string | undefined
  let outDir: string | undefined
  let session: string | undefined
  for (let i = 0; i < kit.length; i++) {
    const word = kit[i]!
    if (!word.startsWith('-')) {
      if (project !== undefined) return refuse('The arguments name more than one Project.')
      project = word
      paths.push(word)
      continue
    }
    if (seen.has(word)) return refuse(`The option ${word} is given twice.`)
    seen.add(word)
    if (FLAG_OPTIONS.has(word)) continue
    if (!PATH_OPTIONS.has(word) && !VALUE_OPTIONS.has(word)) return refuse(`live run does not take ${word.slice(0, 60)} here.`)
    const value = kit[i + 1]
    if (value === undefined || value.startsWith('-')) return refuse(`The option ${word} has no value.`)
    i++
    if (PATH_OPTIONS.has(word)) paths.push(value)
    if (word === '--out-dir') outDir = value
    if (word === '--session') session = value
  }
  if (project === undefined) return refuse('The arguments name no Project.')
  if (outDir === undefined) return refuse('The arguments name no run directory (--out-dir).')
  for (let i = 0; i < engineArgs.length; i++) {
    const word = engineArgs[i]!
    if (word.startsWith('--') && word.length > 2) {
      const name = word.slice(2).split('=', 1)[0]!
      // argparse takes any unambiguous prefix of an option (and `--opt=value`): refuse every spelling of these two.
      if (name !== '' && RESERVED_ENGINE.some(reserved => reserved.startsWith(name))) {
        return refuse(`The recorded Engine argument ${word.slice(0, 60)} would override what the Kit sets.`)
      }
      // A prefix of a path option (argparse takes the unambiguous ones; an ambiguous one fails there, and is checked
      // here all the same): its value is a path.
      const option = name === '' ? undefined : ENGINE_PATH_OPTIONS.find(o => o.startsWith(name))
      if (option !== undefined) {
        const value = word.includes('=') ? word.slice(word.indexOf('=') + 1) : engineArgs[++i]
        if (value === undefined || value === '') return refuse(`The recorded Engine argument --${option} has no value.`)
        paths.push(value)
      }
    } else if (word === '-o' || (word.startsWith('-o') && !word.startsWith('--'))) {
      const value = word === '-o' ? engineArgs[++i] : word.slice(2).replace(/^=/, '')
      if (value === undefined || value === '') return refuse('The recorded Engine argument -o has no file.')
      paths.push(value)
    }
  }
  const up = paths.find(goesUp)
  if (up !== undefined) return refuse(`A path goes up a folder (..), which the app does not follow: ${up.slice(0, 160)}`)
  return { ok: true, run: { project, outDir, paths, engineArgs, ...(session === undefined ? {} : { session }) } }
}
