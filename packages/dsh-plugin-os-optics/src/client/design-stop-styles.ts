/**
 * Styles of the "Stop all work in this conversation" bar (`DesignStopBar.tsx`), appended to the workbench style sheet;
 * light and dark come from the host's tokens.
 */
export const DESIGN_STOP_CSS = `
.osw-stopbar {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; flex: none; padding: 6px 8px 6px 12px;
  border-bottom: 1px solid var(--osw-border); font-size: 12px; line-height: 18px; color: var(--osw-label);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d98a00) 12%, var(--osw-surface));
}
.osw-stopbar[data-os-optics-design-stop="stopped"] { background: var(--osw-surface); color: var(--osw-label-2); }
.osw-stopbar .osw-dot { background: var(--dsw-alias-state-business-primary, #4176e6); }
.osw-stopbar[data-os-optics-design-stop="stopped"] .osw-dot { background: var(--osw-label-3); }
.osw-stopbar-text { flex: 1 1 12em; min-width: 0; overflow-wrap: anywhere; }
.osw-stopbar-note { color: var(--osw-label-2); }
button.osw-stopall, .osw-pill button.osw-stopall {
  display: inline-flex; align-items: center; gap: 6px; flex: none; font: inherit; font-size: 12px; line-height: 18px;
  padding: 3px 10px; border-radius: 6px; cursor: pointer; white-space: nowrap;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary, #d64545) 55%, transparent);
  background: var(--osw-surface); color: var(--dsw-alias-state-error-primary, #c03636);
}
button.osw-stopall:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #d64545) 10%, var(--osw-surface)); }
.osw-stopall:disabled { cursor: progress; opacity: .7; }
.osw-stopall:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: 1px; }
.osw-stopall-pill { display: inline-flex; flex: none; }
.osw-pill button.osw-stopall { padding: 2px 8px; }
[data-presentation="minimized"] .osw-chat > .osw-stopbar { display: none; }
[data-os-optics-view="chat"] .osw-chat > .osw-stopbar { display: flex; }
`
