/**
 * OS Optics identity in the runtime's own surfaces (contract C5), registered by `registerBrand`:
 *
 * - the composer's empty-editor text, through the `conversation.input.placeholder` chain (the runtime's supported
 *   seam; its dictionaries cannot be overridden). Plan mode keeps the runtime's own plan text;
 * - Settings → General → "Current version" (`current-version`), shadowed at priority -1: "OS Optics <version>" from the
 *   launcher's `OS_OPTICS_VERSION` (read through the plugin Host route `os-optics.product`), and nothing else: the
 *   runtime it is built on is named in the workbench's About → Technical details, not promoted here. The runtime's
 *   row showed only its own version (0.3.0-rc.2);
 * - the default workspace's display name: only the record whose folder is the OS Optics default workspace and whose
 *   title is a known default is renamed (through the runtime's `workspace/rename`) to the active locale's name, at
 *   most once per page start, runtime-named record or language switch of this client (`DefaultTitleKeeper`), so
 *   clients in different languages never rename it back and forth. A title the user chose is never touched;
 * - the entries the launcher kept for an older OS Optics folder ("<name> (older OS Optics folder)"): their mark is put
 *   in this client's language by the same rules (`OlderTitleKeeper`), so a zh-CN window does not show it in English;
 *
 * It also publishes the registry's titles by folder, so the workbench header names the focused workspace as the
 * sidebar does.
 */
import { useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { cell, type Cell, type Observable } from './observable.ts'
import { BRAND_NS, brandEn, brandZh, type BrandDict } from './brand-locales.ts'
import { DefaultTitleKeeper, OlderTitleKeeper, placeholderKind, workspaceTitles, type WorkspaceTitles } from './brand-logic.ts'
import { viewerLocale, type ViewerLocale } from './viewer-protocol.ts'
import { readProductInfo, type ProductState } from './product-client.ts'

export type { ProductState } from './product-client.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'osOptics.brand': keyof BrandDict
  }
}

/** Translate over the brand dictionary (`{name}` parameters as the runtime's `t` takes them). */
export type BrandT = (key: keyof BrandDict, params?: Record<string, string>) => string

/** What `registerBrand` hands back for the workbench controls. */
export interface BrandControls {
  /** The product identity from the plugin Host. */
  readonly product: Observable<ProductState>
  /** Workspace display titles by folder (the registry's). */
  readonly workspaceTitles: Observable<WorkspaceTitles>
}

/** Shadowing rank of the version row: below the runtime's 0, so it renders instead. */
export const VERSION_ROW_PRIORITY = -1
/** The runtime's version row (ui-settings-general) and its order in the Updates group. */
export const VERSION_ROW_ID = 'current-version'
const VERSION_ROW_ORDER = 101

function useObservable<T>(source: Observable<T>): T {
  return useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
}

type PlaceholderProps = PropsRuntime<'conversation.input.placeholder'> & {
  readonly t: BrandT
  /** The runtime's own plan-mode text, in the active locale. */
  readonly planText: () => string
}

/** The composer's empty-editor text: optics entry copy, or the runtime's plan text in plan mode. */
export function OpticsPlaceholder({ useSession, useProjection, t, planText }: PlaceholderProps): ReactNode {
  const blank = useSession(s => s.blank || s.awaitingFirstTurn) ?? true
  const readProjection = useProjection as unknown as <S>(key: string, selector: (value: unknown) => S) => S
  // The same rule as the runtime's composer (InputBar): a pending switch counts as the mode it switches to.
  const planActive = readProjection('plan', (plan) => {
    const p = plan as { pending?: unknown; active?: unknown } | null | undefined
    return p != null && (p.pending === true ? p.active !== true : p.active === true)
  }) === true
  const kind = placeholderKind({ planActive, blank })
  const text = kind === 'plan' ? planText() : t(kind === 'start' ? 'placeholder.start' : 'placeholder.continue')
  return <span data-os-optics-placeholder={kind}>{text}</span>
}

/**
 * Settings → General → Updates: the OS Optics product version; a development build when the Host was not started by
 * the launcher; the name alone while the Host's answer is not in or could not be read (no version is made up).
 */
export function ProductVersionRow({ product, t }: { readonly product: Observable<ProductState>; readonly t: BrandT }): ReactNode {
  const state = useObservable(product)
  const info = state.state === 'ready' ? state.info : undefined
  const primary = info === undefined ? t('version.unknown')
    : info.version !== null ? t('version.product', { version: info.version }) : t('version.development')
  return (
    <div className="osw-version-row" data-os-optics-version-row={state.state}>
      <span className="osw-version-primary" data-os-optics-product-version={info?.version ?? ''}>{primary}</span>
    </div>
  )
}

interface WorkspacesFace {
  readonly list: Observable<{ readonly items: readonly { readonly workspaceId: WorkspaceId; readonly path: string; readonly title: string }[] }>
  rename(workspaceId: WorkspaceId, title: string): Promise<unknown>
}

/**
 * Keep the default workspace's display name in this client's language (by the rules of {@link DefaultTitleKeeper}),
 * and publish the registry's titles.
 * @param ctx - client root context.
 * @param product - the product identity (its default workspace folder).
 * @param titles - receives the registry's titles.
 * @param locale - the active locale.
 * @param keeper - decides when this client renames.
 */
function bindWorkspaces(
  ctx: Context, product: Observable<ProductState>, titles: Cell<WorkspaceTitles>, locale: Observable<ViewerLocale>, keeper: DefaultTitleKeeper,
  older: OlderTitleKeeper,
): void {
  ctx.inject(['workspaces'], (child) => {
    const workspaces = (child as unknown as { workspaces: WorkspacesFace }).workspaces
    let inFlight = false
    const sync = (): void => {
      const rows = workspaces.list.getSnapshot().items
      titles.set(workspaceTitles(rows))
      const state = product.getSnapshot()
      // While a rename is under way nothing is decided; its result (and any language switch meanwhile) is seen next.
      if (inFlight) return
      const rename = (state.state === 'ready' ? keeper.next(rows, state.info.defaultWorkspace, locale.getSnapshot()) : undefined)
        ?? older.next(rows, locale.getSnapshot())
      if (rename === undefined) return
      inFlight = true
      // A refused rename is not retried: the keepers have used up the reason it was asked for (the next one goes on).
      workspaces.rename(rename.workspaceId as WorkspaceId, rename.title).then(
        () => { inFlight = false; sync() },
        (error: unknown) => { inFlight = false; console.warn('[os-optics] could not rename a workspace entry', error); sync() },
      )
    }
    child.effect(() => {
      const offs = [workspaces.list.subscribe(sync), product.subscribe(sync), locale.subscribe(sync)]
      sync()
      return () => { for (const off of offs) off() }
    }, 'os-optics: default workspace name')
  })
}

/**
 * Register the brand surfaces. Call once from the client plugin's `apply`.
 * @param ctx - client root context (needs `slots` and `locale`; `workspaces` is used when the runtime composes it).
 * @param deps - `fetch` (tests).
 * @returns the product identity and workspace titles for the workbench controls.
 */
export function registerBrand(ctx: Context, deps: { readonly fetcher?: typeof fetch } = {}): BrandControls {
  const fetcher = deps.fetcher ?? ((input, init) => globalThis.fetch(input, init))
  ctx.effect(() => ctx.locale.register(BRAND_NS, { en: brandEn, zh: brandZh }), 'os-optics: brand locale')
  const conversationT = ctx.locale.bind('conversation') as unknown as (key: string) => string

  const product = cell<ProductState>({ state: 'loading' })
  ctx.effect(() => {
    const abort = new AbortController()
    void readProductInfo(fetcher, abort.signal).then((state) => { if (!abort.signal.aborted) product.set(state) })
    return () => { abort.abort() }
  }, 'os-optics: product info')

  const locale = cell<ViewerLocale>(viewerLocale(ctx.locale.getLocale().active))
  const keeper = new DefaultTitleKeeper()
  const older = new OlderTitleKeeper()
  ctx.on('locale/change', (snapshot) => {
    const next = viewerLocale(snapshot.active)
    if (next === locale.getSnapshot()) return
    // This client's own language switch: the one moment it may move the name between the plugin's titles.
    keeper.localeChanged()
    older.localeChanged()
    locale.set(next)
  })

  const titles = cell<WorkspaceTitles>(new Map())
  bindWorkspaces(ctx, product, titles, locale, keeper, older)

  // Composer text: every editable composer of a Session (the chain's only selector, so it always elects).
  ctx.slots.inject('conversation.input.placeholder', () => ctx.slots.register({
    name: 'conversation.input.placeholder',
    select: () => true,
    locale: BRAND_NS,
    inject: () => ({ planText: () => conversationT('placeholder.plan') }),
  }, OpticsPlaceholder as never))

  // Settings → General: the product's version row instead of the runtime's.
  ctx.slots.inject('settings.general.group.updates.item', () => ctx.slots.register({
    name: 'settings.general.group.updates.item',
    id: VERSION_ROW_ID,
    order: VERSION_ROW_ORDER,
    priority: VERSION_ROW_PRIORITY,
    locale: BRAND_NS,
    inject: () => ({ product }),
  }, ProductVersionRow as never))

  return { product, workspaceTitles: titles }
}
