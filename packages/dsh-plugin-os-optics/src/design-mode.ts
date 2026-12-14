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
  if (value) return value.startsWith('~') ? join(homedir(), value.slice(1)) : value
  return join(homedir(), '.os-optics', 'settings.json')
}

/** What the settings file says: `unreadable` when it exists but is not a JSON object (never overwritten). */
export type FileRead = { state: 'ok'; mode: DesignMode | undefined; document: Record<string, unknown> }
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
  return { state: 'ok', mode: normalizeMode(record[SETTINGS_KEY]), document: record }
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

/**
 * Keeps the two copies of the mode in step and moves the default preset on a switch. Call `sync()` at start, on
 * every volatile update and periodically (the settings file has no change event); calls are serialised.
 */
export class DesignModeSync {
  private mode: DesignMode | undefined
  private lastVolatile: DesignMode | undefined
  private lastFile: DesignMode | undefined | 'missing'
  private chain: Promise<void> = Promise.resolve()
  private readonly ports: DesignModePorts

  constructor(ports: DesignModePorts) {
    this.ports = ports
  }

  /** The mode in force after the last sync (undefined before the first). */
  get current(): DesignMode | undefined { return this.mode }

  sync(): Promise<void> {
    this.chain = this.chain.then(() => this.step()).catch((error: unknown) => {
      this.ports.warn('os-optics design mode: sync failed: %s', error instanceof Error ? error.message : String(error))
    })
    return this.chain
  }

  private async step(): Promise<void> {
    const saved = this.ports.readVolatile()
    const file = await this.ports.readFile()
    const fromFile = file.state === 'ok' ? file.mode : undefined
    const fileKey = file.state === 'unreadable' ? this.lastFile : file.state === 'missing' ? 'missing' : file.mode
    if (this.mode === undefined) {
      // First sync: the file (shared with every agent) wins, then the saved setting, then the default.
      const mode = fromFile ?? saved ?? DEFAULT_MODE
      if (saved !== mode) await this.ports.writeVolatile(mode)
      if (fromFile === undefined && file.state !== 'unreadable') await this.ports.writeFile(mode)
      await this.applyPreset(mode, saved !== undefined && saved !== mode)
      this.mode = mode
    } else if (saved !== undefined && saved !== this.lastVolatile && saved !== this.mode) {
      // The workbench (or Settings) changed it.
      if (fromFile !== saved && file.state !== 'unreadable' && !(await this.ports.writeFile(saved))) {
        this.ports.warn('os-optics design mode: %s is not a JSON object; the design mode was not saved there',
                        'the OS Optics settings file')
      }
      await this.applyPreset(saved, true)
      this.mode = saved
    } else if (fileKey !== this.lastFile && file.state !== 'unreadable') {
      // `os-optics-kit mode set|clear` changed the file: a cleared setting means the default.
      const mode = fromFile ?? DEFAULT_MODE
      if (mode !== this.mode) {
        await this.ports.writeVolatile(mode)
        await this.applyPreset(mode, true)
        this.mode = mode
      }
    }
    this.lastVolatile = this.ports.readVolatile()
    const after = await this.ports.readFile()
    this.lastFile = after.state === 'unreadable' ? this.lastFile : after.state === 'missing' ? 'missing' : after.mode
  }

  private async applyPreset(mode: DesignMode, switched: boolean): Promise<void> {
    const selected = this.ports.selectedDefault()
    if (selected === null) return
    const change = presetChange(mode, selected, switched)
    if (change === undefined) return
    if ('set' in change && !(await this.ports.leadAvailable())) return
    await this.ports.setDefault(change)
  }
}
