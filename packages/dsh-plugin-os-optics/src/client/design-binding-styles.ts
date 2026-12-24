/** Styles of the header's requirement control, the Command Center's team activity line and the stopped run status. */
export const DESIGN_BINDING_CSS = `
.osw-header .osw-binding { flex: 0 1 auto; min-width: 0; max-width: 32ch; gap: 6px; }
@container osw (max-width: 1079px) { .osw-header .osw-binding { max-width: 24ch; } }
.osw-binding-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.osw-binding[data-os-optics-design-binding="unbound"] { color: var(--osw-label-3); }
.osw-binding[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-active, rgba(38,49,72,.1)); }
/* The tag never gives way to the name: only a long solution name is cut, at its own end. */
.osw-binding-tag {
  flex: none; max-width: 16ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 6px; border-radius: 999px; font-size: 11px; line-height: 16px; color: var(--osw-label-2);
  box-shadow: inset 0 0 0 0.5px var(--osw-rule);
}
.osw-binding-panel {
  position: absolute; top: calc(100% + 6px); right: 12px; z-index: 20; box-sizing: border-box;
  display: flex; flex-direction: column; gap: 4px; width: min(44ch, calc(100% - 24px)); max-height: min(60vh, 520px);
  overflow: auto; padding: 8px; border-radius: 10px; border: 1px solid var(--osw-border); background: var(--osw-surface);
  color: var(--osw-label); box-shadow: 0 12px 32px rgba(0,0,0,.18); font-size: 12px; line-height: 18px;
}
.osw-binding-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
button.osw-binding-item {
  display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%; box-sizing: border-box;
  padding: 6px 8px; border: 0; border-radius: 6px; background: transparent; color: var(--osw-label);
  font: inherit; font-size: 12px; line-height: 18px; text-align: left; cursor: pointer;
}
button.osw-binding-item:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06)); }
button.osw-binding-item:disabled { cursor: progress; opacity: .7; }
button.osw-binding-item:focus-visible { outline: 2px solid var(--osw-accent); outline-offset: -2px; }
.osw-binding-item-text { overflow-wrap: anywhere; }
.osw-binding-item-hint { color: var(--osw-label-3); overflow-wrap: anywhere; }
.osw-binding-note { margin: 2px 8px; color: var(--osw-label-2); overflow-wrap: anywhere; }
.osw-binding-error { margin: 2px 8px; color: var(--dsw-alias-state-error-primary, #c03636); overflow-wrap: anywhere; }
.osw-binding-form { display: flex; flex-direction: column; gap: 6px; padding: 2px 8px 4px; }
.osw-binding-form label { display: flex; flex-direction: column; gap: 2px; color: var(--osw-label-2); }
.osw-binding-form input, .osw-binding-form textarea {
  font: inherit; font-size: 12px; padding: 4px 6px; border-radius: 6px; border: 1px solid var(--osw-border);
  background: var(--osw-base); color: var(--osw-label);
}
.osw-binding-form textarea { resize: vertical; min-height: 54px; max-height: 40vh; line-height: 18px; }
.osw-binding-actions { display: flex; gap: 8px; }
.osw-binding-panel > .osw-reset { align-self: flex-start; margin: 2px 8px; }
/* The conversation switched its requirement or solution: one line over the chat, always in view. */
.osw-switch {
  flex: none; display: flex; align-items: center; gap: 8px; box-sizing: border-box; margin: 6px 12px 0; padding: 4px 10px;
  border-radius: 8px; border: 1px solid var(--osw-border); background: var(--osw-surface); color: var(--osw-label-2);
  font-size: 12px; line-height: 18px;
}
.osw-switch { flex-wrap: wrap; }
.osw-switch-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.osw-switch .osw-reset { flex: none; }
/* The answers a person can give in the line: requirements by name (a long name is cut, its tooltip is whole), more, new. */
.osw-switch-actions { flex: 0 1 auto; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.osw-switch .osw-switch-option { flex: 0 1 auto; min-width: 0; max-width: 32ch; overflow: hidden; text-overflow: ellipsis; }
.osw-switch-error { flex: 1 0 100%; margin: 0; }
/* Not in the minimized chat (a one-row pill over the Viewer); it is there again when the chat is opened. */
[data-presentation="minimized"] .osw-chat > .osw-switch { display: none; }
[data-os-optics-view="chat"] .osw-chat > .osw-switch { display: flex; }
/* The team's activity: over the Command Center's stage, separate from the Viewer's own state and counters. */
.osw-activity {
  position: absolute; top: 12px; left: 12px; z-index: 2; box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px;
  max-width: min(48ch, calc(100% - 24px)); margin: 0; padding: 4px 10px; border-radius: 999px;
  border: 1px solid var(--osw-border); background: var(--osw-surface); color: var(--osw-label-2);
  font-size: 12px; line-height: 18px; overflow-wrap: anywhere;
}
.osw-activity .osw-dot { background: var(--dsw-alias-state-business-primary, #4176e6); }
[data-os-optics-run-status="stopped"] .osw-dot { background: var(--dsw-alias-state-warn-primary, #d98a00); }
`
