/**
 * The iframes of a Viewer pool, in one element that `viewer-keep.ts` puts in the page. Made without React, because they
 * outlive the workbench panel. Entries keep their order and are only hidden, never moved, so a cached Viewer keeps its
 * document when it becomes visible again.
 */
import { boundaryDocument, FRAME_SANDBOX, mountViewer } from './viewer-frame.ts'
import { frameDisplayable, type PoolEntry, type ViewerPool } from './viewer-pool.ts'

interface Slot {
  readonly element: HTMLDivElement
  readonly frameKey: number
  readonly boundary: HTMLIFrameElement
}

export class ViewerFrames {
  readonly element: HTMLDivElement
  private readonly pool: ViewerPool
  private readonly slots = new Map<string, Slot>()
  private readonly off: () => void
  private title = ''

  constructor(pool: ViewerPool) {
    this.pool = pool
    this.element = document.createElement('div')
    this.element.className = 'osw-pool'
    this.off = pool.snapshot.subscribe(() => { this.render() })
  }

  /**
   * Name the frames for assistive technology.
   * @param title - the title in the current language.
   */
  setTitle(title: string): void {
    if (title === this.title) return
    this.title = title
    for (const { boundary } of this.slots.values()) {
      boundary.title = title
      const viewer = boundary.contentDocument?.querySelector('iframe')
      if (viewer != null) viewer.title = title
    }
  }

  dispose(): void {
    this.off()
    this.element.remove()
    this.slots.clear()
  }

  private render(): void {
    const { entries, visibleUrl } = this.pool.snapshot.getSnapshot()
    for (const [url, { element }] of this.slots) {
      if (entries.some(e => e.url === url)) continue
      this.slots.delete(url)
      element.remove()
    }
    for (const entry of entries) {
      let slot = this.slots.get(entry.url)
      if (slot?.frameKey !== entry.frameKey) slot = this.load(entry, slot)
      const { element, boundary } = slot
      const selected = entry.url === visibleUrl
      // A frame is displayed only once its current document proved the instance and secret its descriptor names. A lost
      // Viewer whose document had proved itself stays visible, dimmed by the overlay; one that never did is not shown.
      const visible = selected && frameDisplayable(entry)
      element.dataset.visible = String(visible)
      element.setAttribute('aria-hidden', String(!visible))
      if (visible) boundary.removeAttribute('tabindex')
      else boundary.tabIndex = -1
      boundary.toggleAttribute('data-os-optics-viewer-frame', selected)
    }
  }

  /**
   * Load an entry's frame, the first one or the next generation: a boundary iframe (same origin as DSH, never scriptable
   * by the Viewer) whose CSP `frame-src` names only the approved Viewer origin, and inside it the Viewer iframe. See
   * viewer-frame.ts for what the browser enforces there.
   */
  private load({ url, origin, frameKey }: PoolEntry, previous: Slot | undefined): Slot {
    const { pool } = this
    const boundary = document.createElement('iframe')
    boundary.title = this.title
    boundary.dataset.osOpticsPoolFrame = String(frameKey)
    boundary.dataset.osOpticsViewerUrl = url
    // Same flags as the Viewer iframe inside it, which can never exceed them: own origin (needed for the origin check)
    // and scripts only. No popups, no top navigation, no forms, no modals.
    boundary.setAttribute('sandbox', FRAME_SANDBOX)
    boundary.referrerPolicy = 'no-referrer'
    boundary.setAttribute('allow', '')
    // Loopback ports share the DSH page's site and host cookies: the boundary and every frame below it use an ephemeral,
    // cookie-less partition, so the DSH session cookie is never sent to (or readable by) whatever listens there. Before
    // `srcdoc`, because the browser reads it when a navigation starts.
    boundary.setAttribute('credentialless', '')
    // A fresh relay nonce for every boundary document.
    boundary.srcdoc = boundaryDocument(origin, relayNonce())
    let mounted = false
    boundary.addEventListener('load', () => {
      // Only the boundary document counts, never an initial about:blank.
      if (mounted || boundary.contentDocument?.URL !== 'about:srcdoc') return
      mounted = true
      const result = mountViewer(boundary, url, this.title, {
        onBlocked: (blocked) => { pool.frameBlocked(url, frameKey, 'navigation-blocked', blocked) },
        onMessage: (message, receiver) => { pool.handleMessage(message, receiver) },
        // Every document the Viewer iframe loads is challenged again.
        onLoad: () => { pool.frameLoaded(url, frameKey) },
      })
      if (result.ok) pool.attachFrame(url, frameKey, result.handle)
      else pool.frameBlocked(url, frameKey, 'boundary-unavailable', result.reason)
    })
    const element = previous?.element ?? document.createElement('div')
    const slot: Slot = { element, frameKey, boundary }
    this.slots.set(url, slot)
    if (previous === undefined) {
      element.className = 'osw-pool-slot'
      element.dataset.osOpticsPoolEntry = url
      element.append(boundary)
      this.element.append(element)
    } else {
      previous.boundary.replaceWith(boundary)
    }
    return slot
  }
}

function relayNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}
