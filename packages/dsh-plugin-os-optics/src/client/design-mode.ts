/**
 * The user's design mode in the workbench header (os-optics-agent#12).
 *
 * The value is the Host plugin's volatile `designMode` field, read and written through the shared settings forms
 * (`configForms`), so it is saved in the profile and survives restarts. The Host keeps it in step with
 * `os-optics-kit mode` and moves the default preset for new sessions (`../design-mode.ts`).
 */
import type { Cell } from './observable.ts'

export type DesignMode = 'autonomous' | 'user-directed'
export const DESIGN_MODES: readonly DesignMode[] = ['autonomous', 'user-directed']
/** The Host plugin's Loader entry id (its `cordis.patch.yml`); found by its field when an install renames it. */
export const WORKBENCH_ENTRY = 'os-optics-workbench'

export type DesignModeView =
  | { state: 'unavailable'; mode?: undefined }
  | { state: 'ready'; mode: DesignMode; writable: boolean; saving: boolean }

interface FormSnapshot {
  status: 'loading' | 'ready' | 'unavailable'
  value: unknown
  writable: boolean
}

interface Form {
  getSnapshot(): FormSnapshot
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
}

interface Forms {
  get<T>(entryId: string): Form & { getSnapshot(): FormSnapshot & { value: T | undefined } }
  describe(): {
    getSnapshot(): { view?: { namespaces: readonly { ns: string; schema: unknown }[] } | undefined }
    subscribe(listener: () => void): () => void
    ensure(): Promise<void>
  }
}

/** The entry whose settings form has `designMode`, preferring the shipped id. */
export function designModeEntry(namespaces: readonly { ns: string; schema: unknown }[]): string | undefined {
  // A form whose own top-level fields include designMode (as the Host side checks), not any schema that mentions it.
  // The wire schema is serialised by reference (`{uid, refs}`); a plain schema object is accepted too.
  const owns = (schema: unknown): boolean => {
    const wire = schema as { uid?: unknown; refs?: Record<string, unknown>; dict?: unknown } | null | undefined
    const root = wire?.refs !== undefined && wire.uid !== undefined ? wire.refs[String(wire.uid)] : wire
    const dict = (root as { dict?: unknown } | null | undefined)?.dict
    return typeof dict === 'object' && dict !== null && Object.hasOwn(dict, 'designMode')
  }
  if (namespaces.some(view => view.ns === WORKBENCH_ENTRY && owns(view.schema))) return WORKBENCH_ENTRY
  return namespaces.find(view => owns(view.schema))?.ns
}

function modeOf(value: unknown): DesignMode {
  const mode = (value as { designMode?: unknown } | undefined)?.designMode
  return mode === 'user-directed' ? 'user-directed' : 'autonomous'
}

/**
 * Follow the form of the entry that owns `designMode` into `target`.
 * @returns `set` (writes the field) and `dispose`.
 */
export function bindDesignMode(forms: Forms, target: Cell<DesignModeView>): { set(mode: DesignMode): void; dispose(): void } {
  let entry: string | undefined
  let form: Form | undefined
  let offForm: (() => void) | undefined
  let pending: DesignMode | undefined
  const publish = (): void => {
    const snapshot = form?.getSnapshot()
    if (snapshot === undefined || snapshot.status !== 'ready') {
      target.set({ state: 'unavailable' })
      return
    }
    const mode = pending ?? modeOf(snapshot.value)
    const current = target.getSnapshot()
    if (current.state === 'ready' && current.mode === mode && current.writable === snapshot.writable
        && current.saving === (pending !== undefined)) return
    target.set({ state: 'ready', mode, writable: snapshot.writable, saving: pending !== undefined })
  }
  const describe = forms.describe()
  const locate = (): void => {
    const next = designModeEntry(describe.getSnapshot().view?.namespaces ?? [])
    if (next === entry) return
    offForm?.()
    entry = next
    form = next === undefined ? undefined : forms.get(next)
    offForm = form?.subscribe(publish)
    publish()
  }
  const offDescribe = describe.subscribe(locate)
  void describe.ensure()
  locate()
  return {
    set: (mode) => {
      if (form === undefined) return
      pending = mode
      publish()
      void form.set('designMode', mode).catch(() => false).finally(() => {
        if (pending === mode) pending = undefined
        publish()
      })
    },
    dispose: () => { offDescribe(); offForm?.() },
  }
}
