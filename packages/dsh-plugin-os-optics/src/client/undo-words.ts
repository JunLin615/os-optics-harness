/**
 * What an undo left as it was, in words for the result panel (the paths themselves only under its "Which files"
 * details). Kept apart from ImportView so the wording rules run under `node --test`.
 */
import { WORKSPACE_LIST_REL, type KeptChanged } from '../import-contract.ts'
import type { StartT } from './onboarding-controller.ts'
import { countedKey, fill } from './start-locales.ts'

const list = (items: readonly string[]): string => items.join(', ')

/** A file the launcher records by its path, in words: what it holds for the user (undefined: no plain name). */
export function keptName(t: StartT, path: string): string | undefined {
  if (path === WORKSPACE_LIST_REL) return t('res.keptWorkspaceList')
  if (/^dsh\/profiles\/[^/]+\/cordis\.patch\.yml$/.test(path) || path === 'oso/settings.json') return t('res.keptSettings')
  if (/(^|\/)\.credentials\.yaml$/.test(path) || /(^|\/)\.env$/.test(path)) return t('res.keptCredentials')
  return undefined
}

/** Where the launcher keeps a Live design the import added (one folder per design). */
const LIVE_DESIGN = /^workspace\/\.os-optics\/live\/designs\/([^/]+)$/

/**
 * A Live design the undo kept whole because the user went on with it after the import (the launcher lists the design
 * folder itself, with no copy aside), by its name; undefined for any other file.
 */
export function keptLiveDesign(kept: KeptChanged): string | undefined {
  return kept.aside === undefined ? LIVE_DESIGN.exec(kept.path)?.[1] : undefined
}

/**
 * The files an undo left as they were, in words (the paths themselves only under Details); Live designs are said
 * apart (keptLiveText). Undefined when only Live designs were kept.
 */
export function keptChangedText(t: StartT, kept: readonly KeptChanged[], lang: string): string | undefined {
  const files = kept.filter(k => keptLiveDesign(k) === undefined)
  const named = [...new Set(files.flatMap(k => keptName(t, k.path) ?? []))]
  const others = files.filter(k => keptName(t, k.path) === undefined).length
  const parts = [...named, ...(others > 0 ? [fill(t(countedKey('res.keptOther', others, lang)), { n: others })] : [])]
  return parts.length === 0 ? undefined : list(parts)
}

/** The Live designs an undo kept because the user continued them, in words (undefined: none). */
export function keptLiveText(t: StartT, kept: readonly KeptChanged[], lang: string): string | undefined {
  const names = kept.flatMap(k => keptLiveDesign(k) ?? [])
  return names.length === 0 ? undefined : fill(t(countedKey('res.keptLive', names.length, lang)), { list: list(names.map(n => `“${n}”`)) })
}
