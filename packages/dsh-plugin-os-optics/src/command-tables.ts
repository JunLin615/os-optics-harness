/**
 * What the commands of the Kit (`os-optics-kit`) and the Engine (`os-optics`) do to a design, by their arguments. The
 * tables follow the parsers of both programs. A command they do not know counts as a write.
 */

/** `read`: the command changes nothing of a requirement. `write`: it does, or it needs one to work in. */
export type CommandKind = 'read' | 'write'
/** Commands by name. A nested table holds the subcommands of a command, which alone does nothing useful. */
export interface CommandTable { readonly [command: string]: CommandKind | CommandTable }

/**
 * Every top-level command of the Kit, classified on purpose. A `read` runs in a conversation that has no requirement yet
 * without creating one, and a `write` is its first write. An option that names an output file (`KIT_OUTPUTS`) makes a write
 * of a read. `test/unit/requirement-tree.test.ts` fails when the Kit has a top-level command, or a `node` or `requirement`
 * subcommand, that is not here.
 *
 * - `mode`, `skills`, `contrib` and `live demo` may write files, but settings, skills, bundles and a demo of their own.
 * - `live case style` sets how the Live page draws a design. The design stays as it is.
 * - `team review history` releases the history to the reviewer, which the team's record keeps.
 * - `jobs status` stops a meter whose limit has passed.
 * - `node checkout` writes a Project file into the working folder (and outside a host moves HEAD). `node layout` journals a hint.
 */
export const KIT_COMMANDS = {
  summary: 'read', compare: 'read', candidates: 'read', materials: 'read', fans: 'read', field: 'read', view: 'read', mode: 'read', skills: 'read', contrib: 'read',
  edit: 'write', sweep: 'write', plot: 'write', report: 'write', sensitivity: 'write', tolerance: 'write', measurements: 'write', sfr: 'write',
  image: 'write', mtf: 'write', 'field-points': 'write', optimize: 'write', architecture: 'write', zos: 'write', zoom: 'write', render: 'write',
  render3d: 'write', 'optical-paths': 'write',
  mechanical: { example: 'write', check: 'write', pick: 'read' },
  observe: {
    catalog: 'read', estimate: 'read', source: 'read', example: 'read', plan: 'read', repeats: 'read',
    build: 'write', run: 'write', search: 'write', scene: 'write', png: 'write',
  },
  'import-prescription': 'write', export: 'write', figure: 'write',
  barrel: { check: 'read', generate: 'write', compare: 'write' },
  study: { status: 'read', budget: 'read', run: 'write', aggregate: 'write', candidates: 'write', bench: 'write', imaging: 'write' },
  present: { list: 'read', settings: 'read', init: 'write', build: 'write', gallery: 'write', bundle: 'write' },
  live: { demo: 'read', case: { list: 'read', show: 'read', style: 'read', current: 'write' }, run: 'write' },
  modulator: { profiles: 'read', profile: 'read', analyze: 'read', pattern: 'write', place: 'write', 'set-pattern': 'write' },
  cad: { inspect: 'read', import: 'write', export: 'write' },
  dfx: { pose: 'read', rules: 'read', metrics: 'read', profile: { show: 'read', validate: 'read', export: 'write', import: 'write' }, check: 'write' },
  jobs: { probe: 'read', receipts: 'read', status: 'write', init: 'write', run: 'write', cancel: 'write', stop: 'write', recover: 'write', settle: 'write' },
  cases: { list: 'read', vocabulary: 'read', show: 'read', verify: 'read', index: 'read', copy: 'write', patterns: 'write', images: 'write' },
  team: {
    status: 'read', init: 'write', brief: 'write', route: 'write', task: 'write',
    ledger: { list: 'read', add: 'write' },
    role: { list: 'read', show: 'read' },
    review: { audit: 'read', start: 'write', submit: 'write', history: 'write' },
    skill: { list: 'read', show: 'read', new: 'write', promote: 'write' },
  },
  node: {
    commit: 'write', status: 'read', mark: 'write', unmark: 'write', verify: 'read', log: 'read', lineage: 'read', show: 'read',
    diff: 'read', checkout: 'write', ref: 'write', gc: 'write', layout: 'write', schema: 'read', reproduce: 'read',
    solution: { start: 'write', list: 'read', status: 'write', title: 'write' },
    portfolio: {
      init: 'write', add: 'write', remove: 'write', replace: 'write', restore: 'write', close: 'write', event: 'write', export: 'write',
      list: 'read', snapshot: 'read', replay: 'read',
    },
  },
  requirement: { list: 'read', new: 'write', use: 'write', set: 'write' },
} as const satisfies CommandTable

/** The Engine's commands. Those about the device, the catalog, the account and orders change no design. */
export const ENGINE_COMMANDS: CommandTable = {
  validate: 'read', schema: 'read', compare: 'read', catalog: 'read', doctor: 'read', capabilities: 'read', layout: 'read', results: 'read',
  export: 'read', surface: 'read', view: 'read', native: 'read', interop: 'read', account: 'read', resolve: 'read', 'resolve-parts': 'read',
  products: 'read', resolution: 'read', artifacts: 'read', feedback: 'read',
  // A quote writes its review file beside the BOM.
  order: { quote: 'write', create: 'read', show: 'read', list: 'read', 'report-transfer': 'read', withdraw: 'read', layout: 'read', 'mounting-sheet': 'read' },
  // An evaluation prints its result, but it is design work.
  project: {
    example: 'read', verify: 'read', check: 'read', get: 'read', solids: 'read', network: 'read', paraxial: 'read', pupil: 'read',
    'sensor-imaging': 'read', 'cold-stop': 'read', thermal: 'read', cavity: 'read', 'model-from-catalog': 'read', run: 'write', evaluate: 'write',
  },
  workspace: { select: 'read', status: 'read', history: 'read' },
  assembly: { verify: 'read', validate: 'read', 'verify-drawing': 'read', plan: { show: 'read', check: 'read', history: 'read', bom: 'read' } },
}

/** Options with which a command writes files that it would otherwise not write. */
const KIT_OUTPUTS = ['--out', '--report', '--keep', '--commit-holdout', '--update-expected', '--write'] as const
const ENGINE_OUTPUTS = ['-o', '--out', '--output', '--into', '--field-out', '--review-out', '--write-html', '--snapshot', '--report', '--projects-dir'] as const

/** The arguments before `--`, after which nothing is an option. */
const options = (args: readonly string[]): readonly string[] => args.includes('--') ? args.slice(0, args.indexOf('--')) : args

/** Whether the arguments ask how a command works, which runs nothing. A word in a title or a message does not. */
export const asksForHelp = (args: readonly string[]): boolean => options(args).some(word => word === '--help' || word === '-h')

/** Whether an option in `args` is one of `outputs`. Both parsers accept a shortened long option (`--ou x`) and a value in the same word. */
function namesOutput(args: readonly string[], outputs: readonly string[]): boolean {
  return options(args).some((word) => {
    const name = word.split('=', 1)[0]!
    return outputs.some(output => output.startsWith('--') ? name.length > 2 && output.startsWith(name) : word.startsWith(output))
  })
}

function writes(table: CommandTable, outputs: readonly string[], args: readonly string[]): boolean {
  if (args.length === 0 || /^(?:help|--version|-V)$/.test(args[0]!) || asksForHelp(args)) return false
  let found: CommandKind | CommandTable | undefined = table
  for (const word of args) {
    if (typeof found !== 'object') break
    found = Object.hasOwn(found, word) ? found[word] : undefined
  }
  return found !== 'read' || namesOutput(args, outputs)
}

/** Whether `os-optics-kit ARGS` changes a design. */
export const kitWrites = (args: readonly string[]): boolean => writes(KIT_COMMANDS, KIT_OUTPUTS, args)
/** Whether `os-optics ARGS` changes a design. */
export const engineWrites = (args: readonly string[]): boolean => writes(ENGINE_COMMANDS, ENGINE_OUTPUTS, args)
