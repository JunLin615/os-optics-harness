/**
 * The React side of the OS Optics agent-preset copy (`preset-copy.ts`, issue #8): each runtime agent-preset component
 * rendered with every prop the slot renderer gave it, and a `t` that returns OS Optics copy.
 */
import { useMemo } from 'react'
import type { ComponentType, ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { installPresetCopy, presetCopyTranslate, type PresetCopySlots, type PresetTranslate } from './preset-copy.ts'

/** Props as the renderer hands them to a component registered with `locale:` (the `t` seat among them). */
interface WithT { readonly t: PresetTranslate; readonly [prop: string]: unknown }

/**
 * Shadow the runtime's agent-preset surfaces with OS Optics copy. Call once from the client plugin's `apply`.
 * @param ctx - client root context (needs `slots` and `locale`).
 */
export function registerPresetCopy(ctx: Context): void {
  const locale = (): string => ctx.locale.getLocale().active
  const wrappers = new WeakMap<object, ComponentType<WithT>>()
  const wrap = (component: unknown): unknown => {
    if (typeof component !== 'function') return component
    const known = wrappers.get(component)
    if (known !== undefined) return known
    const Upstream = component as ComponentType<WithT>
    function OsOpticsPresetCopy(props: WithT): ReactNode {
      // The renderer hands out a new `t` on every locale or dictionary revision, so the copy follows a switch.
      const t = useMemo(() => presetCopyTranslate(props.t, locale), [props.t])
      return <Upstream {...props} t={t} />
    }
    wrappers.set(component, OsOpticsPresetCopy)
    return OsOpticsPresetCopy
  }
  // The registry by slot name (the keys are the runtime plugin's; this program's SlotMap need not declare them),
  // read through `ctx.slots` on each call so every registration is the plugin's own.
  const registry = (): PresetCopySlots => ctx.slots as unknown as PresetCopySlots
  const slots: PresetCopySlots = {
    entries: name => registry().entries(name),
    subscribe: (name, listener) => registry().subscribe(name, listener),
    register: (options, component) => registry().register(options, component),
  }
  installPresetCopy(slots, (body, label) => ctx.effect(body, label), wrap)
}
