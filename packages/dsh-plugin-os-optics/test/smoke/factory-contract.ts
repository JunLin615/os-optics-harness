// Version-bump smoke probe (type-checked by scripts/smoke-pin.mjs, never bundled or run).
// The workbench renders the shipped Conversation through the `conversation.content` Factory with
// { variant: 'embedded', phase, hero, onWorkspaceSelected }. This file stops compiling when the pinned runtime changes
// those props.
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkspaceSelectedHandler } from '@deepseek-ai/dsh-client-ui-conversation/client'

declare const renderFactorySlot: RenderFactorySlot
declare const onWorkspaceSelected: WorkspaceSelectedHandler

// The occurrence the workbench passes.
export const embeddedActive = renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected })

// What the call accepts for this Factory, read off the call signature itself.
type ContentInput = Parameters<typeof renderFactorySlot<'conversation.content'>>[1]

// The declared input props are exactly these (a new or removed prop fails here; `headline` is optional and unused).
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Expect<T extends true> = T
export type InputKeysUnchanged = Expect<Equal<keyof ContentInput, 'variant' | 'phase' | 'hero' | 'onWorkspaceSelected' | 'headline'>>
export type HeroIsBoolean = Expect<Equal<ContentInput['hero'], boolean>>
// The values we pass stay inside the declared domains.
export type EmbeddedVariantAccepted = Expect<'embedded' extends ContentInput['variant'] ? true : false>
export type PhasesAccepted = Expect<'settling' | 'hero' | 'active' extends ContentInput['phase'] ? true : false>

// Negative controls: prove the call is really typed (each line must keep failing).
// @ts-expect-error -- unknown variant
renderFactorySlot('conversation.content', { variant: 'floating', phase: 'active', hero: false, onWorkspaceSelected })
// @ts-expect-error -- hero is required
renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', onWorkspaceSelected })
// @ts-expect-error -- the workspace pick handler is required
renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false })
// @ts-expect-error -- not a declared Factory
renderFactorySlot('os-optics.not-a-factory', {})
