/** The low-memory notice under the workbench header (state: `memory-notice.ts`). */
import { useSyncExternalStore, type ReactNode } from 'react'
import type { MemoryNoticeControls } from './memory-notice.ts'
import type { memoryNoticeEn } from './memory-notice-locales.ts'

export function MemoryNotice({ controls, t }: {
  readonly controls: MemoryNoticeControls
  readonly t: (key: keyof typeof memoryNoticeEn) => string
}): ReactNode {
  const shown = useSyncExternalStore(controls.shown.subscribe, controls.shown.getSnapshot)
  // The live region is there before its text, so that a screen reader says the text when it comes.
  return (
    <div role="status" data-os-optics-memory-notice={shown ? 'short' : ''} className={shown ? 'osw-memory' : undefined}>
      {shown
        ? (
          <>
            <span className="osw-memory-text">{t('memory.short')}</span>
            <button type="button" className="osw-hbtn" data-os-optics-memory-dismiss="" onClick={controls.dismiss}>{t('memory.dismiss')}</button>
          </>
        )
        : null}
    </div>
  )
}
