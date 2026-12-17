/**
 * Host-mediated save (contract C8). Inside Desktop the Viewer frames are sandboxed without downloads, so a file the
 * user saves from the Viewer ("Save PNG", a CSV or JSON export) is handed to the workbench (`os-optics.download`,
 * checked by viewer-protocol.ts and the pool) and saved here, from the workbench's own page: a Blob and an anchor with
 * `download`, which a browser saves as a download and Electron turns into its save flow. No popup, no new window, no
 * external program, nothing in a URL but a page-local `blob:`.
 */
import type { ViewerDownload } from './viewer-protocol.ts'

/** The decoded bytes of a checked file (its data is base64 of at most DOWNLOAD_MAX_BYTES). */
export function downloadBytes(file: ViewerDownload): Uint8Array<ArrayBuffer> {
  const binary = atob(file.data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** The document faces the save uses (tests pass a fake). */
export interface SaveDocument {
  createElement(tag: 'a'): { href: string; download: string; rel: string; style: { display: string }; click(): void; remove(): void }
  readonly body: { append(node: unknown): void }
}

/** How long the page keeps the file's `blob:` URL after the save started (the browser reads it at once). */
const REVOKE_AFTER_MS = 60_000

/**
 * Save one file the Viewer handed over, from this page.
 * @param file - the checked file.
 * @param doc - the page's document.
 * @param urls - `createObjectURL` / `revokeObjectURL` (the page's `URL`).
 */
export function saveViewerFile(
  file: ViewerDownload,
  doc: SaveDocument = document as unknown as SaveDocument,
  urls: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'> = URL,
): void {
  const blob = new Blob([downloadBytes(file)], { type: file.mime })
  const href = urls.createObjectURL(blob)
  const anchor = doc.createElement('a')
  anchor.href = href
  anchor.download = file.filename
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  doc.body.append(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    const timer: unknown = setTimeout(() => { urls.revokeObjectURL(href) }, REVOKE_AFTER_MS)
    ;(timer as { unref?: () => void }).unref?.()
  }
}
