/**
 * The user's design mode (os-optics-agent#12), Host side.
 *
 * One setting decides how far the agent organises a design on its own:
 * - `autonomous` (自主设计, the default): new sessions start on the `os-optics-lead` preset, which may start
 *   staff, commanders and secretaries; the agent decides per task whether to work alone or as a team.
 * - `user-directed` (用户主导): new sessions start on the deployment default again; the agent follows the user and
 *   starts no team on its own. Every preset, tool and skill stays selectable.
 *
 * The setting is stored twice and kept in step: in this plugin's volatile `designMode` field (what the workbench
 * header edits, saved in the profile) and as `design_mode` in the OS Optics Kit user settings file
 * (`$OS_OPTICS_USER_SETTINGS`, default `~/.os-optics/settings.json`), which `os-optics-kit mode` reads and writes for
 * any agent. A change on either side is copied to the other. A change of mode moves the default preset for new
 * sessions, never a running session's preset; a default the user picked in Settings is changed only on a switch.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export type DesignMode = 'autonomous' | 'user-directed'
export const MODES: readonly DesignMode[] = ['autonomous', 'user-directed']
export const DEFAULT_MODE: DesignMode = 'autonomous'
export const LEAD_PRESET = 'os-optics-lead'
export const STANDARD_PRESET = 'standard'
export const SETTINGS_KEY = 'design_mode'
export const SETTINGS_SCHEMA = 'os-optics-kit.settings'

const ALIASES: Record<string, DesignMode> = {
  'autonomous': 'autonomous', '自主设计': 'autonomous',
  'user-directed': 'user-directed', 'user_directed': 'user-directed', 'userdirected': 'user-directed',
  '用户主导': 'user-directed',
}

/** The mode a stored value names (the Kit's spellings), else undefined. */
export function normalizeMode(value: unknown): DesignMode | undefined {
  if (typeof value !== 'string') return undefined
  const word = value.trim()
  return ALIASES[word.toLowerCase().replace(/ /g, '-')] ?? ALIASES[word]
}

/** The Kit's user settings file. */
export function settingsPath(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.OS_OPTICS_USER_SETTINGS?.trim()
  if (value) return value === '~' || value.startsWith('~/') ? join(homedir(), value.slice(1)) : value
  return join(homedir(), '.os-optics', 'settings.json')
}

/** What the settings file says: `unreadable` when it exists but is not a JSON object (never overwritten). */
export type FileRead = { state: 'ok'; mode: DesignMode | undefined; hasKey: boolean; document: Record<string, unknown> }
  | { state: 'missing' } | { state: 'unreadable' }

export async function readSettings(path: string): Promise<FileRead> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'unreadable' }
  }
  let document: unknown
  try {
    document = text.trim() ? JSON.parse(text) : {}
  } catch {
    return { state: 'unreadable' }
  }
  if (document === null || typeof document !== 'object' || Array.isArray(document)) return { state: 'unreadable' }
  const record = document as Record<string, unknown>
  return { state: 'ok', mode: normalizeMode(record[SETTINGS_KEY]), hasKey: Object.hasOwn(record, SETTINGS_KEY),
           document: record }
}

/** Save `mode` in the settings file, keeping every other key; refused (false) when the file is unreadable. */
export async function writeSettings(path: string, mode: DesignMode): Promise<boolean> {
  const current = await readSettings(path)
  if (current.state === 'unreadable') return false
  const document = { ...(current.state === 'ok' ? current.document : {}), [SETTINGS_KEY]: mode,
                     schema: SETTINGS_SCHEMA, schema_version: 1 }
  await mkdir(dirname(path), { recursive: true })
  const temporary = join(dirname(path), `.settings.json.${process.pid}-${randomUUID().slice(0, 12)}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(document, null, 1)}\n`, 'utf8')
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
  return true
}

/**
 * The default-preset change a mode calls for: `{ set }`, `{ unset: true }` or undefined (leave it).
 * @param mode - the mode now in force.
 * @param selected - the user's selected default preset (undefined: the deployment default applies).
 * @param switched - true when the mode has just changed; false on a first start with no earlier mode.
 */
export function presetChange(mode: DesignMode, selected: string | undefined,
                             switched: boolean): { set: string } | { unset: true } | undefined {
  if (mode === 'autonomous') {
    if (selected === undefined || (switched && selected === STANDARD_PRESET)) return { set: LEAD_PRESET }
    return undefined
  }
  return switched && selected === LEAD_PRESET ? { unset: true } : undefined
}

/** What the sync reads and writes; the Host binds it to the runtime, tests to plain values. */
export interface DesignModePorts {
  /** This plugin's saved `designMode` (undefined before the first save). */
  readVolatile(): DesignMode | undefined
  writeVolatile(mode: DesignMode): Promise<void>
  readFile(): Promise<FileRead>
  writeFile(mode: DesignMode): Promise<boolean>
  /** The user's selected default preset, or undefined; null when the registry cannot be reached. */
  selectedDefault(): string | undefined | null
  setDefault(change: { set: string } | { unset: true }): Promise<void>
  /** Whether the lead preset is registered and loads. */
  leadAvailable(): Promise<boolean>
  warn(message: string, ...args: unknown[]): void
}

type FileKey = DesignMode | 'missing' | 'other'
type PresetPlan = { mode: DesignMode; switched: boolean; tries: number }
/** How many steps a preset change waits for the registry and the lead preset before it is dropped. */
const PRESET_TRIES = 60

/** The file's state as a change detector: the mode it names, `missing`, or `other` (cleared or not a mode). */
function keyOf(file: FileRead, previous: FileKey | undefined): FileKey | undefined {
  if (file.state === 'unreadable') return previous
  if (file.state === 'missing') return 'missing'
  return file.mode ?? 'other'
}

/**
 * Keeps the two copies of the mode in step and moves the default preset on a switch. Call `sync()` at start and on
 * every volatile update, and `poll()` periodically (the settings file has no change event). Steps are serialised;
 * a poll is skipped while a step is queued or running. Each step remembers exactly what it saw or wrote, so a change
 * that lands while a step runs is picked up by the next one.
 */
export class DesignModeSync {
  private mode: DesignMode | undefined
  private lastVolatile: DesignMode | undefined
  private lastFile: FileKey | undefined
  /** A preset change that could not be applied yet (registry or lead preset not ready): retried on each step. */
  private pending: PresetPlan | undefined
  private chain: Promise<void> = Promise.resolve()
  private queued = 0
  private disposed = false
  private lastWarning: string | undefined
  /** The volatile value from before a write of ours that has not shown up yet (a lagging commit), if any. */
  private staleVolatile: DesignMode | undefined
  private readonly ports: DesignModePorts

  constructor(ports: DesignModePorts) {
    this.ports = ports
  }

  /** The mode in force after the last sync (undefined before the first). */
  get current(): DesignMode | undefined { return this.mode }

  sync(): Promise<void> {
    if (this.disposed) return this.chain
    this.queued += 1
    this.chain = this.chain.then(() => this.step()).then(() => { this.lastWarning = undefined }, (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      // Warn once per distinct failure, so a lasting refusal does not log every poll.
      if (message !== this.lastWarning) this.ports.warn('os-optics design mode: sync failed: %s', message)
      this.lastWarning = message
    }).finally(() => { this.queued -= 1 })
    return this.chain
  }

  /** A periodic check of the settings file; skipped while another step is queued or running. */
  poll(): Promise<void> {
    return this.queued > 0 ? this.chain : this.sync()
  }

  /** Stop: queued steps end without writing. */
  dispose(): void {
    this.disposed = true
  }

  private async step(): Promise<void> {
    if (this.disposed) return
    const saved = this.ports.readVolatile()
    if (saved !== this.staleVolatile) this.staleVolatile = undefined
    const file = await this.ports.readFile()
    if (this.disposed) return
    const fromFile = file.state === 'ok' ? file.mode : undefined
    const fileKey = keyOf(file, this.lastFile)
    if (this.mode === undefined) {
      // First sync: the file (shared with every agent) wins, then the saved setting, then the default.
      const mode = fromFile ?? saved ?? DEFAULT_MODE
      if (saved !== mode) await this.writeVolatile(mode, saved)
      this.lastVolatile = mode
      this.lastFile = fileKey
      // Copy a non-default choice to a file that has none, so the Kit reads it; leave a value the Kit does not
      // know (it warns about it) and leave the file absent while the mode is the default.
      const fileHasNone = file.state === 'missing' || (file.state === 'ok' && !file.hasKey)
      if (fileHasNone && mode !== DEFAULT_MODE && await this.ports.writeFile(mode)) this.lastFile = mode
      this.mode = mode
      this.pending = { mode, switched: saved !== undefined && saved !== mode, tries: 0 }
    } else if (saved !== undefined && saved !== this.lastVolatile && saved !== this.mode && saved !== this.staleVolatile) {
      // The workbench (or Settings) changed it.
      this.lastVolatile = saved
      this.lastFile = fileKey
      if (fromFile !== saved) {
        if (file.state !== 'unreadable' && await this.ports.writeFile(saved)) this.lastFile = saved
        else this.ports.warn('os-optics design mode: %s cannot be read; the design mode was not saved there',
                             'the OS Optics settings file')
      }
      this.mode = saved
      this.pending = { mode: saved, switched: true, tries: 0 }
    } else if (fileKey !== this.lastFile) {
      // `os-optics-kit mode set|clear` changed the file: a cleared setting means the default.
      this.lastFile = fileKey
      const mode = fromFile ?? DEFAULT_MODE
      if (mode !== this.mode) {
        if (saved !== mode) await this.writeVolatile(mode, saved)
        this.lastVolatile = mode
        this.mode = mode
        this.pending = { mode, switched: true, tries: 0 }
      }
    } else if (saved !== undefined) {
      this.lastVolatile = saved
    }
    const plan = this.pending
    if (plan !== undefined && !this.disposed) {
      plan.tries += 1
      if (await this.applyPreset(plan) || plan.tries >= PRESET_TRIES) {
        if (this.pending === plan) this.pending = undefined
      }
    }
  }

  private async writeVolatile(mode: DesignMode, before: DesignMode | undefined): Promise<void> {
    await this.ports.writeVolatile(mode)
    // Until the commit shows, the old value is ours, not a header switch.
    this.staleVolatile = this.ports.readVolatile() === mode ? undefined : before
  }

  /** Apply a plan; false when the registry or the lead preset is not ready yet (retry later). */
  private async applyPreset(plan: PresetPlan): Promise<boolean> {
    const selected = this.ports.selectedDefault()
    if (selected === null) return false
    const change = presetChange(plan.mode, selected, plan.switched)
    if (change === undefined) return true
    if ('set' in change) {
      if (!(await this.ports.leadAvailable())) return false
      // The user may have picked a preset while the presets were checked: decide again on what is there now.
      const now = this.ports.selectedDefault()
      if (now === null) return false
      if (now !== selected) {
        const again = presetChange(plan.mode, now, plan.switched)
        if (again === undefined) return true
        if (!('set' in again)) { await this.ports.setDefault(again); return true }
      }
    }
    if (this.disposed) return true
    await this.ports.setDefault(change)
    return true
  }
}
