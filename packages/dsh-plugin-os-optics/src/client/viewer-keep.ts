/**
 * The window's Viewer outlives the workbench panel. The runtime unmounts the panel while a global page (Plugins,
 * Automation tasks) is open, and an iframe loads again whenever it is taken out of the document. So the frames live in
 * one element of our own. `Node.moveBefore` moves it without a reload: into the panel's Viewer pane while the panel is
 * mounted, else into a parking element, which is out of sight at the size the pane had and `inert`. There the browser
 * stops the frames' animation (they are off the screen) and the pool reads and probes nothing; the project lease stays,
 * so the launcher keeps the Viewer running.
 *
 * In a browser without `moveBefore` the Viewer is released with the panel and loads again.
 */
import type { ViewerFrames } from './viewer-frames.ts'
import type { ViewerPool } from './viewer-pool.ts'
import type { WorkspaceViewerLease } from './workspace-viewer-client.ts'

/** What a window that shows the Viewer has: one of each. */
export interface ViewerSeat {
  readonly pool: ViewerPool
  readonly frames: ViewerFrames
  /** A lease on the focused project's own Viewer, served by the OS Optics launcher (contract C10). */
  readonly lease: WorkspaceViewerLease
}

type Movable = Element & { moveBefore?: (node: Node, child: Node | null) => void }

export class ViewerKeep {
  private seat: ViewerSeat | undefined
  private parking: HTMLElement | undefined
  private readonly create: () => ViewerSeat
  private readonly publish: (seat: ViewerSeat | undefined) => void

  /**
   * @param create - makes a new pool with its frames and its lease.
   * @param publish - told which Viewer the panel shows (undefined: none).
   */
  constructor(create: () => ViewerSeat, publish: (seat: ViewerSeat | undefined) => void) {
    this.create = create
    this.publish = publish
  }

  /** The kept Viewer, or a new one. */
  open(): ViewerSeat {
    return this.seat ??= this.create()
  }

  /**
   * Show the Viewer in the panel's pane.
   * @param pane - the element that holds the frames, in the document.
   */
  show(pane: HTMLElement): void {
    const seat = this.open()
    const { element } = seat.frames
    if (element.isConnected) (pane as Movable).moveBefore!(element, null)
    else pane.append(element)
    this.parking?.remove()
    this.parking = undefined
    this.publish(seat)
    seat.pool.start()
  }

  /** The panel goes away. To be called while the pane is still in the document. */
  leave(): void {
    const { seat } = this
    if (seat === undefined) return
    const { element } = seat.frames
    if ((element as Movable).moveBefore === undefined || !element.isConnected) { this.close(); return }
    this.publish(undefined)
    seat.pool.pause()
    const { width, height } = element.getBoundingClientRect()
    const focused = document.activeElement
    if (focused !== null && element.contains(focused)) (focused as HTMLElement).blur()
    const parking = document.createElement('div')
    parking.dataset.osOpticsViewerParked = ''
    parking.inert = true
    parking.setAttribute('aria-hidden', 'true')
    parking.style.cssText = `position:fixed;top:0;left:-20000px;width:${width}px;height:${height}px;overflow:hidden;visibility:hidden`
    document.body.append(parking)
    ;(parking as Movable).moveBefore!(element, null)
    this.parking = parking
  }

  /** Release the Viewer: Chat Only, or the plugin is unloaded. */
  close(): void {
    const { seat } = this
    if (seat === undefined) return
    this.seat = undefined
    this.publish(undefined)
    seat.pool.dispose()
    seat.lease.dispose()
    seat.frames.dispose()
    this.parking?.remove()
    this.parking = undefined
  }
}
